// Target file: 01-saas-api/backend/tests/integration/security-audit.test.ts

import net from "net";
import Redis from "ioredis";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { uuidv7 } from "uuidv7";
import { app } from "../../src/app";
import { pool, withTenantTransaction } from "../../src/config/database";
import { appRedisOptions, redis } from "../../src/config/redis";
import { PLAN_RATE_LIMITS } from "../../src/middleware/rate-limiter";
import { auditRepository } from "../../src/modules/audit/audit.repository";
import { auditService, GENESIS_HASH } from "../../src/modules/audit/audit.service";
import { Client } from "pg";

function extractRefreshTokenCookie(res: { headers: Record<string, unknown> }): string {
  const setCookie = res.headers["set-cookie"];
  const cookies = Array.isArray(setCookie)
    ? (setCookie as string[])
    : typeof setCookie === "string"
      ? [setCookie]
      : [];

  for (const cookie of cookies) {
    const match = cookie.match(/^refreshToken=([^;]+)/);
    if (match?.[1]) {
      return decodeURIComponent(match[1]);
    }
  }

  throw new Error("Missing refreshToken in Set-Cookie header");
}

describe(
  "Milestone 5.5: Security Hardening, Audit Logs & Edge Adversarial Suite",
  { timeout: 30000 },
  () => {
    const tenantId = uuidv7();
    let userToken: string;
    let userId: string;

    beforeAll(async () => {
      // 1. Create Tenant
      await pool.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'Security Corp', $2)`, [
        tenantId,
        `security-corp-${Date.now()}`,
      ]);

      // 2. Register User
      const signupRes = await request(app)
        .post("/api/v1/auth/signup")
        .send({
          email: `sec_${Date.now()}@example.com`,
          password: "StrongPassword123!",
          fullName: "Security Officer",
        });
      userToken = signupRes.body.data.accessToken;
      userId = signupRes.body.data.user.id;

      // 3. Add User as Tenant OWNER
      await pool.query(
        `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`,
        [tenantId, userId],
      );
    });

    afterAll(async () => {
      // Cleanup Redis rate limit keys and denylist entries
      const keys = await redis.keys("rl:*");
      if (keys.length > 0) {
        await redis.del(...keys);
      }
    });

    // ===========================================================================
    // 1. Security Headers & Rate Limiting
    // ===========================================================================
    describe("Security Headers & Sliding-Window Rate Limiter", () => {
      it("should include OWASP security headers on all responses", async () => {
        const res = await request(app).get("/api/v1/health");

        expect(res.status).toBe(200);
        expect(res.headers["content-security-policy"]).toBeDefined();
        expect(res.headers["x-content-type-options"]).toBe("nosniff");
        expect(res.headers["strict-transport-security"]).toBeDefined();
        expect(res.headers["x-frame-options"]).toBe("SAMEORIGIN");
      });

      it("should enforce rate limiting and return RFC 9457 429 when threshold exceeded", async () => {
        // Clear any prior rate limit keys so we start with a fresh window
        const keys = await redis.keys("rl:*");
        if (keys.length > 0) {
          await redis.del(...keys);
        }

        // The auth router rate limit is 20 requests per minute
        // Fire 20 requests sequentially to exhaust the quota
        for (let i = 0; i < 20; i++) {
          await request(app)
            .post("/api/v1/auth/login")
            .send({ email: "invalid@example.com", password: "wrong" });
        }

        // The 21st request must trigger 429 Too Many Requests
        const throttledRes = await request(app)
          .post("/api/v1/auth/login")
          .send({ email: "invalid@example.com", password: "wrong" });

        expect(throttledRes.status).toBe(429);
        expect(throttledRes.body.code).toBe("RATE_LIMIT_EXCEEDED");
        expect(throttledRes.headers["retry-after"]).toBeDefined();
        expect(throttledRes.headers["ratelimit-remaining"]).toBe("0");
      });
    });

    it("should reject IP-spoofing attempts via X-Forwarded-For when exhausting rate limits", async () => {
      // Clear rate limit keys
      const keys = await redis.keys("rl:*");
      if (keys.length > 0) {
        await redis.del(...keys);
      }

      const realClientIp = "198.51.100.25";

      // Attacker attempts to evade rate limiting by randomizing the leftmost IP
      // while the reverse proxy appends the real client IP on each hop
      for (let i = 1; i <= 20; i++) {
        const fakeSpoofedIp = `10.0.0.${i}`;
        await request(app)
          .post("/api/v1/auth/login")
          .set("X-Forwarded-For", `${fakeSpoofedIp}, ${realClientIp}`)
          .send({ email: "invalid@example.com", password: "wrong" });
      }

      // The 21st request attempts another new fake IP, but Express trust proxy
      // correctly binds the bucket to realClientIp, rejecting the request with 429
      const blockedRes = await request(app)
        .post("/api/v1/auth/login")
        .set("X-Forwarded-For", `172.16.0.99, ${realClientIp}`)
        .send({ email: "invalid@example.com", password: "wrong" });

      expect(blockedRes.status).toBe(429);
      expect(blockedRes.body.code).toBe("RATE_LIMIT_EXCEEDED");
    });

    it("should mount apiRateLimiter across /api/v1 routes while exempting health probes", async () => {
      const liveEdgeKeys = async (): Promise<string[]> =>
        (await redis.keys("rl:api:ip:*")).filter((k) => !k.endsWith(":seq"));
      const staleEdgeKeys = await redis.keys("rl:api:ip:*");
      if (staleEdgeKeys.length > 0) {
        await redis.del(...staleEdgeKeys);
      }

      // 1. Health check probes must NOT be rate limited and should omit rate limit headers
      const healthRes = await request(app).get("/api/v1/health");
      expect(healthRes.status).toBe(200);
      expect(healthRes.headers["ratelimit-limit"]).toBeUndefined();
      expect(await liveEdgeKeys()).toHaveLength(0);

      // 2. Standard API routes under /api/v1 must pass through the per-IP apiRateLimiter.
      //    The RateLimit-* headers are set by the innermost limiter that ran (the plan
      //    tier on tenant routes), so check the edge limiter's own Redis bucket instead.
      const apiRes = await request(app)
        .get("/api/v1/projects")
        .set("Authorization", `Bearer ${userToken}`)
        .set("X-Tenant-ID", tenantId);

      expect(apiRes.status).toBe(200);
      expect(apiRes.headers["ratelimit-limit"]).toBeDefined();
      expect(apiRes.headers["ratelimit-remaining"]).toBeDefined();
      expect(await liveEdgeKeys()).toHaveLength(1);
    });

    it("should NOT allow random unverified Bearer or pat_live_ tokens to bypass pre-auth IP rate limiting", async () => {
      const rateLimitKeys = await redis.keys("rl:*");
      if (rateLimitKeys.length > 0) {
        await redis.del(...rateLimitKeys);
      }

      const attackerIp = "198.51.100.77";

      // The edge limit sits above the top plan quota (thousands/min), so pre-fill the
      // attacker's IP bucket and let the last few real forged-token requests exhaust it.
      // This still proves that unverified tokens are counted against the IP bucket.
      const edgeLimit = Math.max(...Object.values(PLAN_RATE_LIMITS)) * 2;
      const realAttempts = 5;
      const ipKey = `rl:api:ip:ip:${attackerIp}`;
      const now = Date.now();
      const seed = redis.pipeline();
      for (let i = 0; i < edgeLimit - realAttempts; i++) {
        seed.zadd(ipKey, now, `${now}:seed:${i}`);
      }
      seed.expire(ipKey, 120);
      await seed.exec();

      for (let i = 0; i < realAttempts; i++) {
        const res = await request(app)
          .get("/api/v1/projects")
          .set("X-Forwarded-For", attackerIp)
          .set("Authorization", `Bearer forged.jwt.token.${i}`);

        expect(res.status).toBe(401);
      }

      const blockedRes = await request(app)
        .get("/api/v1/projects")
        .set("X-Forwarded-For", attackerIp)
        .set("Authorization", "Bearer pat_live_random_unverified_101");

      expect(blockedRes.status).toBe(429);
      expect(blockedRes.body.code).toBe("RATE_LIMIT_EXCEEDED");
    });

    // ===========================================================================
    // 2. Instant JWT Revocation via Redis Denylist
    // ===========================================================================
    describe("Immediate JWT Revocation on Logout", () => {
      it("should immediately reject a logged-out access token with 401 TOKEN_REVOKED", async () => {
        // Clear rate limit keys so this login is not throttled
        const rateLimitKeys = await redis.keys("rl:*");
        if (rateLimitKeys.length > 0) {
          await redis.del(...rateLimitKeys);
        }

        // 1. Login to obtain fresh tokens
        const loginRes = await request(app)
          .post("/api/v1/auth/login")
          .send({
            email: (await pool.query("SELECT email FROM users WHERE id = $1", [userId])).rows[0]
              .email,
            password: "StrongPassword123!",
          });
        const freshAccessToken = loginRes.body.data.accessToken;
        expect(loginRes.body.data.refreshToken).toBeUndefined();
        const refreshToken = extractRefreshTokenCookie(loginRes);

        // 2. Verify token works before logout
        const beforeLogout = await request(app)
          .get("/api/v1/projects")
          .set("Authorization", `Bearer ${freshAccessToken}`)
          .set("X-Tenant-ID", tenantId);
        expect(beforeLogout.status).toBe(200);

        // 3. Logout providing the Bearer token and HttpOnly refresh cookie
        const logoutRes = await request(app)
          .post("/api/v1/auth/logout")
          .set("Authorization", `Bearer ${freshAccessToken}`)
          .set("Cookie", [`refreshToken=${refreshToken}`])
          .send();
        expect(logoutRes.status).toBe(200);

        // 4. Immediately attempt to use that same access token
        const afterLogout = await request(app)
          .get("/api/v1/projects")
          .set("Authorization", `Bearer ${freshAccessToken}`)
          .set("X-Tenant-ID", tenantId);

        expect(afterLogout.status).toBe(401);
        expect(afterLogout.body.code).toBe("TOKEN_REVOKED");
      });
    });

    // ===========================================================================
    // 3. Tamper-Evident Hash-Chained Audit Logs
    // ===========================================================================
    describe("Tamper-Evident Hash-Chained Audit Logs", () => {
      let entry1Id: string;
      let entry2Id: string;

      it("should build a valid cryptographic hash chain from Genesis", async () => {
        // Record 3 events
        const e1 = await auditService.recordEvent({
          tenantId,
          actorId: userId,
          action: "project.created",
          resourceType: "project",
          resourceId: "proj-1",
          payload: { name: "Audit Test Project" },
        });
        entry1Id = e1.id;
        expect(e1.previous_hash).toBe(GENESIS_HASH);
        expect(e1.current_hash).toHaveLength(64);

        const e2 = await auditService.recordEvent({
          tenantId,
          actorId: userId,
          action: "task.created",
          resourceType: "task",
          resourceId: "task-1",
          payload: { title: "Audit Task 1" },
        });
        entry2Id = e2.id;
        expect(e2.previous_hash).toBe(e1.current_hash);

        const e3 = await auditService.recordEvent({
          tenantId,
          actorId: userId,
          action: "task.updated",
          resourceType: "task",
          resourceId: "task-1",
          payload: { status: "DONE" },
        });
        expect(e3.previous_hash).toBe(e2.current_hash);

        // Verify chain integrity
        const verifyResult = await auditService.verifyChain(tenantId);
        expect(verifyResult.isValid).toBe(true);
        expect(verifyResult.totalEntries).toBe(3);

        // Verify bounded keyset pagination on auditRepository.listForTenant (no OFFSET)
        const auditPage1 = await withTenantTransaction(tenantId, (client) =>
          auditRepository.listForTenant(client, tenantId, { limit: 2 }),
        );
        expect(auditPage1.items).toHaveLength(2);
        expect(auditPage1.pageInfo.hasNextPage).toBe(true);
        expect(auditPage1.pageInfo.endCursor).toBeTruthy();

        const auditPage2 = await withTenantTransaction(tenantId, (client) =>
          auditRepository.listForTenant(client, tenantId, {
            limit: 2,
            cursor: auditPage1.pageInfo.endCursor ?? undefined,
          }),
        );
        expect(auditPage2.items).toHaveLength(1);
        expect(auditPage2.pageInfo.hasNextPage).toBe(false);
        const seenAuditIds = [
          ...auditPage1.items.map((a) => a.id),
          ...auditPage2.items.map((a) => a.id),
        ];
        expect(new Set(seenAuditIds).size).toBe(3);
      });

      it("should enforce database-level immutability trigger preventing UPDATE and DELETE", async () => {
        // Attempting to UPDATE an audit record must be rejected by Postgres trigger
        await expect(
          withTenantTransaction(tenantId, (client) =>
            client.query("UPDATE audit_logs SET action = 'tampered' WHERE id = $1", [entry1Id]),
          ),
        ).rejects.toThrow(/immutable and cannot be updated/);

        // Attempting to DELETE an audit record must also be rejected
        await expect(
          withTenantTransaction(tenantId, (client) =>
            client.query("DELETE FROM audit_logs WHERE id = $1", [entry1Id]),
          ),
        ).rejects.toThrow(/immutable and cannot be deleted/);
      });

      it("should unblock GDPR user deletion by setting actor_id to NULL without trigger error", async () => {
        // 1. Create a user
        const gdprUserId = uuidv7();
        await pool.query(
          `INSERT INTO users (id, email, password_hash, full_name) VALUES ($1, $2, 'dummy_hash', 'GDPR User')`,
          [gdprUserId, `gdpr_${Date.now()}@example.com`],
        );

        // 2. Record an audit log for this user
        const gdprLog = await auditService.recordEvent({
          tenantId,
          actorId: gdprUserId,
          action: "task.created",
          resourceType: "task",
          resourceId: "task-gdpr-1",
          payload: { note: "User will exercise Right to Erasure" },
        });

        // 3. Delete the user (executes ON DELETE SET NULL on audit_logs.actor_id)
        await pool.query(`DELETE FROM users WHERE id = $1`, [gdprUserId]);

        // 4. Verify audit log entry still exists, with actor_id set to null (anonymized)
        const checkRes = await withTenantTransaction(tenantId, (client) =>
          client.query(`SELECT actor_id, action FROM audit_logs WHERE id = $1`, [gdprLog.id]),
        );
        expect(checkRes.rows[0]?.actor_id).toBeNull();
        expect(checkRes.rows[0]?.action).toBe("task.created");
      });

      it("should unblock tenant cascade deletion without trigger error", async () => {
        // 1. Create a disposable tenant
        const disposableTenantId = uuidv7();
        await pool.query(
          `INSERT INTO tenants (id, name, slug) VALUES ($1, 'Disposable Tenant', $2)`,
          [disposableTenantId, `disp-${Date.now()}`],
        );

        // 2. Record an audit log under this tenant
        await auditService.recordEvent({
          tenantId: disposableTenantId,
          actorId: null,
          action: "tenant.provisioned",
          resourceType: "tenant",
          resourceId: disposableTenantId,
        });

        // 3. Delete the tenant (executes ON DELETE CASCADE on audit_logs)
        await pool.query(`DELETE FROM tenants WHERE id = $1`, [disposableTenantId]);

        // 4. Verify tenant and its audit records were cleanly wiped
        const tenantRes = await pool.query(`SELECT id FROM tenants WHERE id = $1`, [
          disposableTenantId,
        ]);
        expect(tenantRes.rows).toHaveLength(0);
      });

      it("should detect tampering if a historical record's contents are altered", async () => {
        const migrationUrl = process.env.MIGRATION_DATABASE_URL ?? "";
        const isLocal = migrationUrl.includes("localhost") || migrationUrl.includes("127.0.0.1");
        const ownerClient = new Client({
          connectionString: migrationUrl,
          ssl: isLocal ? false : { rejectUnauthorized: true },
        });
        await ownerClient.connect();
        try {
          // Temporarily bypass trigger as table owner to simulate malicious DB alteration
          await ownerClient.query(
            "ALTER TABLE audit_logs DISABLE TRIGGER trg_audit_logs_immutable",
          );
          await ownerClient.query(
            "UPDATE audit_logs SET action = 'tampered.action' WHERE id = $1",
            [entry2Id],
          );
          await ownerClient.query("ALTER TABLE audit_logs ENABLE TRIGGER trg_audit_logs_immutable");

          // Verify chain must immediately flag the tampering
          const verification = await auditService.verifyChain(tenantId);
          expect(verification.isValid).toBe(false);
          expect(verification.tamperedIndex).toBe(1);
          expect(verification.tamperedLogId).toBe(entry2Id);
          expect(verification.reason).toMatch(/stored current_hash does not match/i);
        } finally {
          await ownerClient.query("ALTER TABLE audit_logs ENABLE TRIGGER trg_audit_logs_immutable");
          await ownerClient.end();
        }
      });
    });

    // ===========================================================================
    // 4. Labels, Comments & Trigram Fuzzy Search
    // ===========================================================================
    describe("Labels, Comments & pg_trgm Fuzzy Search", () => {
      it("should support labels, task-label associations, and comments with RLS", async () => {
        const labelId = uuidv7();
        const commentId = uuidv7();
        const projectId = uuidv7();
        const taskId = uuidv7();

        // 1–4. Seed Project, Task, Label, Task-Label, and Comment inside an RLS-scoped transaction
        await withTenantTransaction(tenantId, async (client) => {
          await client.query(
            `INSERT INTO projects (id, tenant_id, name, key, created_by) VALUES ($1, $2, 'Search Proj', 'SP', $3)`,
            [projectId, tenantId, userId],
          );
          await client.query(
            `INSERT INTO tasks (id, tenant_id, project_id, number, title, description, created_by)
           VALUES ($1, $2, $3, 1, 'Deploy Kubernetes cluster on AWS', 'Production infrastructure setup', $4)`,
            [taskId, tenantId, projectId, userId],
          );
          await client.query(
            `INSERT INTO labels (id, tenant_id, name, color) VALUES ($1, $2, 'DevOps', '#3B82F6')`,
            [labelId, tenantId],
          );
          await client.query(
            `INSERT INTO task_labels (task_id, label_id, tenant_id) VALUES ($1, $2, $3)`,
            [taskId, labelId, tenantId],
          );
          await client.query(
            `INSERT INTO comments (id, tenant_id, task_id, author_id, content) VALUES ($1, $2, $3, $4, 'Cluster deployed successfully')`,
            [commentId, tenantId, taskId, userId],
          );
        });

        // 5. Query task list with typo search "Kubrenetes" -> should match via word_similarity
        const searchRes = await request(app)
          .get("/api/v1/tasks?search=Kubrenetes")
          .set("Authorization", `Bearer ${userToken}`)
          .set("X-Tenant-ID", tenantId);

        expect(searchRes.status).toBe(200);
        expect(searchRes.body.data.items.length).toBeGreaterThanOrEqual(1);
        expect(searchRes.body.data.items[0].title).toBe("Deploy Kubernetes cluster on AWS");
      });
    });

    // ===========================================================================
    // 5. Redis Outage Resilience (Milestone 5.7 - Phase 0.8)
    // ===========================================================================
    describe("Redis Outage Resilience & Fail-Open / Fail-Closed Boundaries", () => {
      it("should fail fast under commandTimeout instead of hanging when Redis stops responding", async () => {
        // Spin up a frozen TCP server that accepts sockets but never sends a Redis reply
        const activeSockets = new Set<net.Socket>();
        const blackholeServer = net.createServer((socket) => {
          activeSockets.add(socket);
          socket.on("close", () => activeSockets.delete(socket));
          // Intentionally ignore incoming bytes
        });

        await new Promise<void>((resolve) => {
          blackholeServer.listen(0, "127.0.0.1", () => resolve());
        });

        const address = blackholeServer.address();
        if (!address || typeof address === "string") {
          throw new Error("Failed to bind blackhole TCP server");
        }

        const outageClient = new Redis({
          ...appRedisOptions,
          host: "127.0.0.1",
          port: address.port,
          retryStrategy: () => null, // Do not keep reconnecting after test failure
        });
        outageClient.on("error", () => {
          // Suppress expected connection/timeout errors in test runner
        });

        try {
          const startedAt = Date.now();
          await expect(outageClient.exists("denylist:jwt:outage-check")).rejects.toThrow(
            /timed out|connection is closed/i,
          );
          const elapsedMs = Date.now() - startedAt;

          // Must reject quickly (commandTimeout: 500ms) rather than hanging indefinitely
          expect(elapsedMs).toBeLessThan(1500);
        } finally {
          outageClient.disconnect(false);
          for (const socket of activeSockets) {
            socket.destroy();
          }
          await new Promise<void>((resolve) => blackholeServer.close(() => resolve()));
        }
      });

      it("should fail open on rate limiter when Redis errors so public login stays available", async () => {
        const evalSpy = vi
          .spyOn(redis, "eval")
          .mockRejectedValueOnce(new Error("Command timed out"));

        try {
          const res = await request(app).post("/api/v1/auth/login").send({
            email: "nonexistent@example.com",
            password: "wrong-password",
          });

          // Rate limiter failed open -> request reached auth controller (401, not 500/503)
          expect(res.status).toBe(401);
          expect(res.body.code).toBe("INVALID_CREDENTIALS");
        } finally {
          evalSpy.mockRestore();
        }
      });

      it("should fail closed with 503 on JWT denylist check when Redis errors", async () => {
        const evalSpy = vi
          .spyOn(redis, "eval")
          .mockRejectedValueOnce(new Error("Command timed out"));
        const mgetSpy = vi
          .spyOn(redis, "mget")
          .mockRejectedValueOnce(new Error("Command timed out"));

        try {
          const res = await request(app)
            .get("/api/v1/projects")
            .set("Authorization", `Bearer ${userToken}`)
            .set("X-Tenant-ID", tenantId);

          expect(res.status).toBe(503);
          expect(res.body.code).toBe("AUTH_REVOCATION_UNAVAILABLE");
        } finally {
          evalSpy.mockRestore();
          mgetSpy.mockRestore();
        }
      });

      it("should fail closed with 503 on Idempotency-Key when Redis errors", async () => {
        const evalSpy = vi
          .spyOn(redis, "eval")
          .mockRejectedValueOnce(new Error("Command timed out"));
        const existsSpy = vi.spyOn(redis, "exists").mockResolvedValueOnce(0);
        const setSpy = vi.spyOn(redis, "set").mockRejectedValueOnce(new Error("Command timed out"));

        try {
          const res = await request(app)
            .post("/api/v1/tasks")
            .set("Authorization", `Bearer ${userToken}`)
            .set("X-Tenant-ID", tenantId)
            .set("Idempotency-Key", uuidv7())
            .send({
              projectId: uuidv7(),
              title: "Should Fail Closed Under Outage",
            });

          expect(res.status).toBe(503);
          expect(res.body.code).toBe("IDEMPOTENCY_UNAVAILABLE");
        } finally {
          evalSpy.mockRestore();
          existsSpy.mockRestore();
          setSpy.mockRestore();
        }
      });
    });
  },
);
