import http from "http";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { uuidv7 } from "uuidv7";
import { app } from "../../src/app";
import { pool, withTenantTransaction } from "../../src/config/database";
import { notificationsQueue, webhooksQueue } from "../../src/jobs/queues";
import { notificationWorker, webhookWorker } from "../../src/jobs/worker";
import { verifyWebhookSignature } from "../../src/lib/webhook-signature";
import { webhookRepository } from "../../src/modules/webhooks/webhook.repository";
import { WebhookDeliveryService } from "../../src/services/webhook-delivery.service";
import { outboxRelayService } from "../../src/services/outbox-relay.service";
import { redis } from "../../src/config/redis";
import { patCacheKey } from "../../src/lib/cache";
import { hashPat } from "../../src/lib/pat";

interface CapturedWebhookRequest {
  headers: http.IncomingHttpHeaders;
  rawBody: string;
  body: Record<string, unknown>;
}

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 8000,
  intervalMs = 50,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

describe("Milestone 5: PAT Scopes, HMAC Webhooks & Circuit Breaker", { timeout: 30000 }, () => {
  const tenantId = uuidv7();
  const projectId = uuidv7();

  let adminToken: string;
  let adminUserId: string;

  // Local test HTTP server acting as the customer's webhook receiver
  let receiverServer: http.Server;
  let receiverUrl: string;
  let receiverStatus = 200;
  const receivedRequests: CapturedWebhookRequest[] = [];

  beforeAll(async () => {
    // 1. Spin up real local HTTP webhook receiver on a random available port
    receiverServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const rawBody = Buffer.concat(chunks).toString("utf8");
        let parsedBody: Record<string, unknown> = {};
        try {
          parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
        } catch {
          // Keep empty object if non-JSON
        }
        receivedRequests.push({
          headers: req.headers,
          rawBody,
          body: parsedBody,
        });
        res.writeHead(receiverStatus, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ received: true }));
      });
    });

    await new Promise<void>((resolve) => {
      receiverServer.listen(0, "127.0.0.1", () => resolve());
    });
    const address = receiverServer.address();
    if (!address || typeof address === "string") {
      throw new Error("Failed to bind local webhook receiver server");
    }
    receiverUrl = `http://127.0.0.1:${address.port}/hooks`;

    // 2. Seed Tenant, Admin User & Project in PostgreSQL
    await pool.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'Webhook Corp', $2)`, [
      tenantId,
      `webhook-corp-${Date.now()}`,
    ]);

    const signupRes = await request(app)
      .post("/api/v1/auth/signup")
      .send({
        email: `wh_admin_${Date.now()}@example.com`,
        password: "StrongPassword123!",
        fullName: "Webhook Admin",
      });

    adminToken = signupRes.body.data.accessToken;
    adminUserId = signupRes.body.data.user.id;

    await pool.query(
      `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'ADMIN')`,
      [tenantId, adminUserId],
    );

    await withTenantTransaction(tenantId, (client) =>
      client.query(
        `INSERT INTO projects (id, tenant_id, name, key, created_by) VALUES ($1, $2, 'Platform', 'PLAT', $3)`,
        [projectId, tenantId, adminUserId],
      ),
    );
  });

  beforeEach(() => {
    receivedRequests.length = 0;
    receiverStatus = 200;
  });

  afterAll(async () => {
    await Promise.all([
      webhookWorker.close(),
      notificationWorker.close(),
      webhooksQueue.close(),
      notificationsQueue.close(),
      new Promise<void>((resolve) => receiverServer.close(() => resolve())),
    ]);
  });

  describe("Personal Access Tokens (PAT) & Scope Boundaries", () => {
    let readOnlyPatId: string;
    let readOnlyRawToken: string;

    it("should mint a PAT with one-time rawToken exposure and omit it from listings", async () => {
      const res = await request(app)
        .post("/api/v1/pats")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({
          name: "CI Read-Only Webhooks",
          scopes: ["webhooks:read"],
        });

      expect(res.status).toBe(201);
      expect(res.body.data.pat.rawToken).toMatch(/^pat_live_/);
      readOnlyPatId = res.body.data.pat.id;
      readOnlyRawToken = res.body.data.pat.rawToken;

      const listRes = await request(app)
        .get("/api/v1/pats")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId);

      expect(listRes.status).toBe(200);
      const listed = listRes.body.data.pats.find((p: { id: string }) => p.id === readOnlyPatId);
      expect(listed).toBeDefined();
      expect(listed.rawToken).toBeUndefined();
    });

    it("should allow webhooks:read PAT to list webhooks but block webhooks:write (403 INSUFFICIENT_SCOPE)", async () => {
      const listRes = await request(app)
        .get("/api/v1/webhooks")
        .set("Authorization", `Bearer ${readOnlyRawToken}`);

      expect(listRes.status).toBe(200);

      const createRes = await request(app)
        .post("/api/v1/webhooks")
        .set("Authorization", `Bearer ${readOnlyRawToken}`)
        .send({
          url: receiverUrl,
          events: ["task.created"],
        });

      expect(createRes.status).toBe(403);
      expect(createRes.body.code).toBe("INSUFFICIENT_SCOPE");
    });

    it("should block a webhooks:read PAT from accessing tasks or projects (403 INSUFFICIENT_SCOPE)", async () => {
      // 1. Attempt reading tasks with a webhooks-scoped PAT
      const tasksRes = await request(app)
        .get("/api/v1/tasks")
        .set("Authorization", `Bearer ${readOnlyRawToken}`);

      expect(tasksRes.status).toBe(403);
      expect(tasksRes.body.code).toBe("INSUFFICIENT_SCOPE");

      // 2. Attempt reading projects with a webhooks-scoped PAT
      const projectsRes = await request(app)
        .get("/api/v1/projects")
        .set("Authorization", `Bearer ${readOnlyRawToken}`);

      expect(projectsRes.status).toBe(403);
      expect(projectsRes.body.code).toBe("INSUFFICIENT_SCOPE");
    });

    it("should enforce read vs write boundaries and write-implies-read for tasks and projects", async () => {
      // 1. Mint a tasks:read PAT
      const readPatRes = await request(app)
        .post("/api/v1/pats")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({
          name: "Tasks Read-Only Token",
          scopes: ["tasks:read"],
        });

      expect(readPatRes.status).toBe(201);
      const tasksReadOnlyToken = readPatRes.body.data.pat.rawToken as string;

      // 2. tasks:read can read tasks
      const listTasksRes = await request(app)
        .get("/api/v1/tasks")
        .set("Authorization", `Bearer ${tasksReadOnlyToken}`);

      expect(listTasksRes.status).toBe(200);

      // 3. tasks:read cannot create a task (403)
      const createTaskDenied = await request(app)
        .post("/api/v1/tasks")
        .set("Authorization", `Bearer ${tasksReadOnlyToken}`)
        .send({
          projectId,
          title: "Unauthorized Task Creation",
        });

      expect(createTaskDenied.status).toBe(403);
      expect(createTaskDenied.body.code).toBe("INSUFFICIENT_SCOPE");

      // 4. Mint a tasks:write PAT
      const writePatRes = await request(app)
        .post("/api/v1/pats")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({
          name: "Tasks Write Token",
          scopes: ["tasks:write"],
        });

      expect(writePatRes.status).toBe(201);
      const tasksWriteToken = writePatRes.body.data.pat.rawToken as string;

      // 5. tasks:write can create a task
      const createTaskAllowed = await request(app)
        .post("/api/v1/tasks")
        .set("Authorization", `Bearer ${tasksWriteToken}`)
        .send({
          projectId,
          title: "Authorized Task Creation via PAT",
        });

      expect(createTaskAllowed.status).toBe(201);

      // 6. tasks:write implies tasks:read (can list tasks)
      const listTasksWithWrite = await request(app)
        .get("/api/v1/tasks")
        .set("Authorization", `Bearer ${tasksWriteToken}`);

      expect(listTasksWithWrite.status).toBe(200);

      // 7. tasks:write CANNOT read projects (cross-resource isolation)
      const projectsDenied = await request(app)
        .get("/api/v1/projects")
        .set("Authorization", `Bearer ${tasksWriteToken}`);

      expect(projectsDenied.status).toBe(403);
      expect(projectsDenied.body.code).toBe("INSUFFICIENT_SCOPE");
    });

    it("should block a PAT from minting another PAT via requireUserSession (403 PAT_ACTION_DISALLOWED)", async () => {
      const res = await request(app)
        .post("/api/v1/pats")
        .set("Authorization", `Bearer ${readOnlyRawToken}`)
        .send({
          name: "Nested Escalated Token",
          scopes: ["*"],
        });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe("PAT_ACTION_DISALLOWED");
    });

    it("should immediately reject a revoked PAT with 401 PAT_REVOKED", async () => {
      const revokeRes = await request(app)
        .delete(`/api/v1/pats/${readOnlyPatId}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId);

      expect(revokeRes.status).toBe(204);

      const retryRes = await request(app)
        .get("/api/v1/webhooks")
        .set("Authorization", `Bearer ${readOnlyRawToken}`);

      expect(retryRes.status).toBe(401);
      expect(retryRes.body.code).toBe("PAT_REVOKED");
    });

    it("should cache PAT lookups in Redis and invalidate immediately on revocation", async () => {
      const createRes = await request(app)
        .post("/api/v1/pats")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({
          name: "Cache Invalidation Token",
          scopes: ["projects:read"],
        });

      expect(createRes.status).toBe(201);
      const cachedPatId = createRes.body.data.pat.id as string;
      const cachedRawToken = createRes.body.data.pat.rawToken as string;
      const cacheKey = patCacheKey(hashPat(cachedRawToken));

      // 1. First request populates Redis cache
      const firstRes = await request(app)
        .get("/api/v1/projects")
        .set("Authorization", `Bearer ${cachedRawToken}`);

      expect(firstRes.status).toBe(200);
      const cachedValue = await redis.get(cacheKey);
      expect(cachedValue).not.toBeNull();

      // 2. Revoking the PAT deletes the Redis cache entry immediately
      const revokeRes = await request(app)
        .delete(`/api/v1/pats/${cachedPatId}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId);

      expect(revokeRes.status).toBe(204);
      expect(await redis.get(cacheKey)).toBeNull();

      // 3. Subsequent request is rejected with 401 PAT_REVOKED (not served stale from cache)
      const afterRevokeRes = await request(app)
        .get("/api/v1/projects")
        .set("Authorization", `Bearer ${cachedRawToken}`);

      expect(afterRevokeRes.status).toBe(401);
      expect(afterRevokeRes.body.code).toBe("PAT_REVOKED");
    });
  });

  describe("End-to-End Webhook Delivery, HMAC Signing & Secret Rotation", () => {
    let subscriptionId: string;
    let signingSecret: string;

    it("should register a webhook, deliver task.created with valid HMAC signature, and reject tampering", async () => {
      const subRes = await request(app)
        .post("/api/v1/webhooks")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({
          url: receiverUrl,
          events: ["task.created"],
        });

      expect(subRes.status).toBe(201);
      expect(subRes.body.data.subscription.secret).toMatch(/^whsec_/);
      subscriptionId = subRes.body.data.subscription.id;
      signingSecret = subRes.body.data.subscription.secret;

      const taskRes = await request(app)
        .post("/api/v1/tasks")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({
          projectId,
          title: "Verify Outbound HMAC Webhook",
          priority: "HIGH",
        });

      expect(taskRes.status).toBe(201);
      const taskId = taskRes.body.data.task.id;

      await waitFor(() => receivedRequests.length === 1);

      const delivered = receivedRequests[0]!;
      expect(delivered.headers["x-webhook-event"]).toBe("task.created");
      expect(delivered.headers["x-webhook-delivery"]).toBeDefined();
      expect(delivered.body.event).toBe("task.created");
      expect((delivered.body.data as { id: string }).id).toBe(taskId);

      const sigHeader = delivered.headers["x-webhook-signature"] as string;
      expect(verifyWebhookSignature(delivered.rawBody, sigHeader, signingSecret)).toBe(true);

      // Adversarial checks: tampered payload & expired tolerance window
      const tamperedBody = delivered.rawBody.replace("HIGH", "LOW");
      expect(verifyWebhookSignature(tamperedBody, sigHeader, signingSecret)).toBe(false);
      expect(verifyWebhookSignature(delivered.rawBody, sigHeader, signingSecret, -1)).toBe(false);
    });

    it("should invalidate old secret and sign with new secret after rotation", async () => {
      const rotateRes = await request(app)
        .post(`/api/v1/webhooks/${subscriptionId}/rotate-secret`)
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId);

      expect(rotateRes.status).toBe(200);
      const newSecret = rotateRes.body.data.subscription.secret as string;
      expect(newSecret).toMatch(/^whsec_/);
      expect(newSecret).not.toBe(signingSecret);

      await request(app)
        .post("/api/v1/tasks")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({
          projectId,
          title: "Verify Rotated Secret",
        });

      await waitFor(() => receivedRequests.length === 1);

      const delivered = receivedRequests[0]!;
      const sigHeader = delivered.headers["x-webhook-signature"] as string;

      expect(verifyWebhookSignature(delivered.rawBody, sigHeader, signingSecret)).toBe(false);
      expect(verifyWebhookSignature(delivered.rawBody, sigHeader, newSecret)).toBe(true);

      // Clean up active subscription before circuit breaker suite
      const deleteRes = await request(app)
        .delete(`/api/v1/webhooks/${subscriptionId}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId);
      expect(deleteRes.status).toBe(204);

      // Secret rotation and deletion are audited with the admin as actor, and the
      // rotation entry carries no secret material.
      await outboxRelayService.trigger();
      const auditRows = await withTenantTransaction(tenantId, async (client) => {
        const res = await client.query<{
          action: string;
          actor_id: string | null;
          payload: object;
        }>(
          `SELECT action, actor_id, payload FROM audit_logs
           WHERE tenant_id = $1 AND resource_id = $2
             AND action IN ('webhook.secret_rotated', 'webhook.deleted')
           ORDER BY seq`,
          [tenantId, subscriptionId],
        );
        return res.rows;
      });
      expect(auditRows).toEqual([
        { action: "webhook.secret_rotated", actor_id: adminUserId, payload: {} },
        {
          action: "webhook.deleted",
          actor_id: adminUserId,
          payload: { url: receiverUrl },
        },
      ]);
    });
  });

  describe("Circuit Breaker Deactivation & Delivery Audit Logs", () => {
    it("should auto-deactivate subscription after consecutive failures and record audit logs", async () => {
      const subRes = await request(app)
        .post("/api/v1/webhooks")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({
          url: receiverUrl,
          events: ["project.created"],
        });

      expect(subRes.status).toBe(201);
      const brokenSubId = subRes.body.data.subscription.id as string;

      // Simulate permanently dead endpoint (404 triggers immediate UnrecoverableError)
      receiverStatus = 404;
      const fastBreakerService = new WebhookDeliveryService(webhookRepository, 3);

      for (let i = 1; i <= 3; i++) {
        const deliveryId = uuidv7();
        await expect(
          fastBreakerService.deliver(
            {
              correlationId: uuidv7(),
              tenantId,
              enqueuedAt: new Date().toISOString(),
              deliveryId,
              subscriptionId: brokenSubId,
              event: "project.created",
              payload: { id: deliveryId, event: "project.created", data: { attempt: i } },
            },
            1,
            1,
          ),
        ).rejects.toThrow();
      }

      // Verify circuit breaker tripped is_active -> false
      const inspectRes = await request(app)
        .get(`/api/v1/webhooks/${brokenSubId}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId);

      expect(inspectRes.status).toBe(200);
      expect(inspectRes.body.data.subscription.isActive).toBe(false);
      expect(inspectRes.body.data.subscription.consecutiveFailures).toBe(3);

      // 4th delivery attempt must be skipped without hitting receiverServer
      const countBefore = receivedRequests.length;
      await fastBreakerService.deliver(
        {
          correlationId: uuidv7(),
          tenantId,
          enqueuedAt: new Date().toISOString(),
          deliveryId: uuidv7(),
          subscriptionId: brokenSubId,
          event: "project.created",
          payload: { id: uuidv7(), event: "project.created", data: {} },
        },
        1,
        1,
      );
      expect(receivedRequests.length).toBe(countBefore);

      // Verify audit logs captured all 3 404 failures
      const logsRes = await request(app)
        .get(`/api/v1/webhooks/${brokenSubId}/deliveries`)
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId);

      expect(logsRes.status).toBe(200);
      expect(logsRes.body.data.deliveries).toHaveLength(3);
      expect(logsRes.body.data.deliveries[0].responseStatus).toBe(404);
      expect(logsRes.body.data.pageInfo).toEqual({
        hasNextPage: false,
        endCursor: expect.any(String),
      });

      // Bounded query validation on deliveries
      for (const badLimit of ["abc", "0", "101"]) {
        const invalidRes = await request(app)
          .get(`/api/v1/webhooks/${brokenSubId}/deliveries?limit=${badLimit}`)
          .set("Authorization", `Bearer ${adminToken}`)
          .set("X-Tenant-ID", tenantId);

        expect(invalidRes.status).toBe(422);
        expect(invalidRes.body.code).toBe("VALIDATION_ERROR");
      }

      // Keyset pagination across all 3 deliveries with limit=2
      const page1 = await request(app)
        .get(`/api/v1/webhooks/${brokenSubId}/deliveries?limit=2`)
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId);

      expect(page1.status).toBe(200);
      expect(page1.body.data.deliveries).toHaveLength(2);
      expect(page1.body.data.pageInfo.hasNextPage).toBe(true);

      const page2 = await request(app)
        .get(
          `/api/v1/webhooks/${brokenSubId}/deliveries?limit=2&cursor=${page1.body.data.pageInfo.endCursor}`,
        )
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId);

      expect(page2.status).toBe(200);
      expect(page2.body.data.deliveries).toHaveLength(1);
      expect(page2.body.data.pageInfo.hasNextPage).toBe(false);

      const seenDeliveryIds = [
        ...(page1.body.data.deliveries as Array<{ id: string }>).map((d) => d.id),
        ...(page2.body.data.deliveries as Array<{ id: string }>).map((d) => d.id),
      ];
      expect(new Set(seenDeliveryIds).size).toBe(3);
    });
  });
  // ===========================================================================
  // Cross-Tenant IDOR / BOLA Defense Verification (Milestone 5.6 - Phase 0.2)
  // ===========================================================================
  describe("Cross-Tenant IDOR / BOLA Isolation Guards", () => {
    const tenantBId = uuidv7();
    let tenantBToken: string;
    let tenantBUserId: string;
    let victimSubId: string;

    beforeAll(async () => {
      // 1. Provision Tenant B
      await pool.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'Tenant B Corp', $2)`, [
        tenantBId,
        `tenant-b-${Date.now()}`,
      ]);

      // 2. Register Tenant B Admin User
      const signupB = await request(app)
        .post("/api/v1/auth/signup")
        .send({
          email: `tenant_b_admin_${Date.now()}@example.com`,
          password: "StrongPassword123!",
          fullName: "Tenant B Admin",
        });

      tenantBToken = signupB.body.data.accessToken;
      tenantBUserId = signupB.body.data.user.id;

      await pool.query(
        `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'ADMIN')`,
        [tenantBId, tenantBUserId],
      );

      // 3. Tenant A creates a webhook subscription (the victim resource)
      const subRes = await request(app)
        .post("/api/v1/webhooks")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({
          url: "https://example.com/tenant-a-events",
          events: ["task.created", "project.created"],
        });

      expect(subRes.status).toBe(201);
      victimSubId = subRes.body.data.subscription.id;
    });

    it("should return 404 when Tenant B attempts to read Tenant A's webhook subscription", async () => {
      const res = await request(app)
        .get(`/api/v1/webhooks/${victimSubId}`)
        .set("Authorization", `Bearer ${tenantBToken}`)
        .set("X-Tenant-ID", tenantBId);

      expect(res.status).toBe(404);
      expect(res.body.code).toBe("NOT_FOUND");
    });

    it("should return 404 when Tenant B attempts to update Tenant A's webhook subscription", async () => {
      const res = await request(app)
        .patch(`/api/v1/webhooks/${victimSubId}`)
        .set("Authorization", `Bearer ${tenantBToken}`)
        .set("X-Tenant-ID", tenantBId)
        .send({
          url: "https://attacker.com/intercepted",
        });

      expect(res.status).toBe(404);
    });

    it("should return 404 when Tenant B attempts to rotate secret for Tenant A's webhook", async () => {
      const res = await request(app)
        .post(`/api/v1/webhooks/${victimSubId}/rotate-secret`)
        .set("Authorization", `Bearer ${tenantBToken}`)
        .set("X-Tenant-ID", tenantBId);

      expect(res.status).toBe(404);
    });

    it("should return 404 when Tenant B attempts to view delivery logs for Tenant A's webhook", async () => {
      const res = await request(app)
        .get(`/api/v1/webhooks/${victimSubId}/deliveries`)
        .set("Authorization", `Bearer ${tenantBToken}`)
        .set("X-Tenant-ID", tenantBId);

      expect(res.status).toBe(404);
    });

    it("should return 404 when Tenant B attempts to delete Tenant A's webhook subscription", async () => {
      const res = await request(app)
        .delete(`/api/v1/webhooks/${victimSubId}`)
        .set("Authorization", `Bearer ${tenantBToken}`)
        .set("X-Tenant-ID", tenantBId);

      expect(res.status).toBe(404);

      // Verify the subscription still exists safely under Tenant A
      const verifyRes = await request(app)
        .get(`/api/v1/webhooks/${victimSubId}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId);

      expect(verifyRes.status).toBe(200);
      expect(verifyRes.body.data.subscription.id).toBe(victimSubId);
    });

    it("should never include Tenant A's webhook in Tenant B's subscription listing", async () => {
      const res = await request(app)
        .get("/api/v1/webhooks")
        .set("Authorization", `Bearer ${tenantBToken}`)
        .set("X-Tenant-ID", tenantBId);

      expect(res.status).toBe(200);
      const subIds = res.body.data.subscriptions.map((s: { id: string }) => s.id);
      expect(subIds).not.toContain(victimSubId);
    });
    describe("Transactional Outbox Crash-Recovery & Retry Guarantees", () => {
      const outboxTenantId = uuidv7();
      const outboxProjectId = uuidv7();
      let outboxToken: string;

      beforeAll(async () => {
        await pool.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'Outbox Corp', $2)`, [
          outboxTenantId,
          `outbox-corp-${Date.now()}`,
        ]);

        const signupRes = await request(app)
          .post("/api/v1/auth/signup")
          .send({
            email: `outbox_admin_${Date.now()}@example.com`,
            password: "StrongPassword123!",
            fullName: "Outbox Admin",
          });

        outboxToken = signupRes.body.data.accessToken;
        const outboxUserId = signupRes.body.data.user.id;

        await pool.query(
          `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'ADMIN')`,
          [outboxTenantId, outboxUserId],
        );

        await withTenantTransaction(outboxTenantId, (client) =>
          client.query(
            `INSERT INTO projects (id, tenant_id, name, key, created_by) VALUES ($1, $2, 'Outbox Proj', 'OUT', $3)`,
            [outboxProjectId, outboxTenantId, outboxUserId],
          ),
        );

        const subRes = await request(app)
          .post("/api/v1/webhooks")
          .set("Authorization", `Bearer ${outboxToken}`)
          .set("X-Tenant-ID", outboxTenantId)
          .send({
            url: receiverUrl,
            events: ["task.created"],
          });

        expect(subRes.status).toBe(201);
      });

      it("should still deliver webhook after simulated crash between DB commit and BullMQ enqueue", async () => {
        // Simulate process crash right after DB commit (trigger never executes)
        const triggerSpy = vi.spyOn(outboxRelayService, "trigger").mockResolvedValueOnce();

        let createdTaskId: string;
        try {
          const taskRes = await request(app)
            .post("/api/v1/tasks")
            .set("Authorization", `Bearer ${outboxToken}`)
            .set("X-Tenant-ID", outboxTenantId)
            .send({
              projectId: outboxProjectId,
              title: "Crash Between Commit And Enqueue",
              priority: "URGENT",
            });

          expect(taskRes.status).toBe(201);
          createdTaskId = taskRes.body.data.task.id;
        } finally {
          triggerSpy.mockRestore();
        }

        // Immediately after crash: zero webhooks sent, but outbox row is durably PENDING
        expect(receivedRequests).toHaveLength(0);
        const pendingRes = await pool.query<{ id: string; status: string }>(
          `SELECT id, status FROM outbox_events WHERE tenant_id = $1 AND event_type = 'webhook.fanout'`,
          [outboxTenantId],
        );
        expect(pendingRes.rows).toHaveLength(1);
        expect(pendingRes.rows[0]?.status).toBe("PENDING");
        const outboxId = pendingRes.rows[0]!.id;

        // Simulate worker restart polling the outbox
        const relayed = await outboxRelayService.processBatch();
        expect(relayed).toBeGreaterThanOrEqual(1);

        await waitFor(() => receivedRequests.length === 1);
        expect(receivedRequests[0]?.body.event).toBe("task.created");
        expect((receivedRequests[0]?.body.data as { id: string }).id).toBe(createdTaskId);

        const processedRes = await pool.query<{ status: string }>(
          `SELECT status FROM outbox_events WHERE id = $1`,
          [outboxId],
        );
        expect(processedRes.rows[0]?.status).toBe("PROCESSED");
      });

      it("should reclaim stale PROCESSING outbox leases if a relay worker crashes mid-batch", async () => {
        const staleId = uuidv7();
        const staleTaskId = uuidv7();
        await pool.query(
          `INSERT INTO outbox_events (id, tenant_id, event_type, payload, status, updated_at)
         VALUES ($1, $2, 'webhook.fanout', $3, 'PROCESSING', CURRENT_TIMESTAMP - INTERVAL '180 seconds')`,
          [
            staleId,
            outboxTenantId,
            JSON.stringify({
              tenantId: outboxTenantId,
              event: "task.created",
              data: { id: staleTaskId, title: "Stale Lease Task" },
              correlationId: uuidv7(),
              occurredAt: new Date().toISOString(),
            }),
          ],
        );

        await outboxRelayService.processBatch();

        await waitFor(() => receivedRequests.length === 1);
        expect((receivedRequests[0]?.body.data as { id: string }).id).toBe(staleTaskId);

        const checkRes = await pool.query<{ status: string }>(
          `SELECT status FROM outbox_events WHERE id = $1`,
          [staleId],
        );
        expect(checkRes.rows[0]?.status).toBe("PROCESSED");
      });

      it("should retry outbox event with backoff if Redis/BullMQ fails during relay", async () => {
        const triggerSpy = vi.spyOn(outboxRelayService, "trigger").mockResolvedValueOnce();
        let retryTaskId: string;

        try {
          const taskRes = await request(app)
            .post("/api/v1/tasks")
            .set("Authorization", `Bearer ${outboxToken}`)
            .set("X-Tenant-ID", outboxTenantId)
            .send({
              projectId: outboxProjectId,
              title: "Outbox Retry On Redis Outage",
            });
          expect(taskRes.status).toBe(201);
          retryTaskId = taskRes.body.data.task.id;
        } finally {
          triggerSpy.mockRestore();
        }

        // Force BullMQ enqueue to fail during first relay attempt
        const addSpy = vi
          .spyOn(webhooksQueue, "add")
          .mockRejectedValueOnce(new Error("Simulated Redis ECONNREFUSED"));

        try {
          await outboxRelayService.processBatch();
        } finally {
          addSpy.mockRestore();
        }

        const retryRowRes = await pool.query<{
          id: string;
          status: string;
          attempts: number;
          last_error: string | null;
        }>(
          `SELECT id, status, attempts, last_error
         FROM outbox_events
         WHERE tenant_id = $1 AND status = 'PENDING'
         ORDER BY created_at DESC
         LIMIT 1`,
          [outboxTenantId],
        );

        expect(retryRowRes.rows[0]?.status).toBe("PENDING");
        expect(retryRowRes.rows[0]?.attempts).toBe(1);
        expect(retryRowRes.rows[0]?.last_error).toMatch(/ECONNREFUSED/);

        // Fast-forward next_attempt_at so test doesn't sleep 2s for exponential backoff
        const retryOutboxId = retryRowRes.rows[0]!.id;
        await pool.query(
          `UPDATE outbox_events SET next_attempt_at = CURRENT_TIMESTAMP WHERE id = $1`,
          [retryOutboxId],
        );

        await outboxRelayService.processBatch();
        await waitFor(() => receivedRequests.length === 1);
        expect((receivedRequests[0]?.body.data as { id: string }).id).toBe(retryTaskId);
      });

      it("should roll back outbox events when the business transaction fails", async () => {
        const countBefore = await pool.query<{ count: string }>(
          `SELECT COUNT(*)::text AS count FROM outbox_events WHERE tenant_id = $1`,
          [outboxTenantId],
        );

        const failedRes = await request(app)
          .post("/api/v1/tasks")
          .set("Authorization", `Bearer ${outboxToken}`)
          .set("X-Tenant-ID", outboxTenantId)
          .send({
            projectId: outboxProjectId,
            title: "Should Rollback Together",
            assigneeId: uuidv7(), // Not a tenant member -> throws 400 INVALID_ASSIGNEE
          });

        expect(failedRes.status).toBe(400);

        const countAfter = await pool.query<{ count: string }>(
          `SELECT COUNT(*)::text AS count FROM outbox_events WHERE tenant_id = $1`,
          [outboxTenantId],
        );
        expect(countAfter.rows[0]?.count).toBe(countBefore.rows[0]?.count);
      });
    });
  });

  describe("Bounded Queries, Keyset Pagination & Cross-Route Idempotency", () => {
    it("should reject invalid pagination limits on GET /api/v1/pats and GET /api/v1/webhooks", async () => {
      for (const badLimit of ["abc", "-5", "101"]) {
        const patRes = await request(app)
          .get(`/api/v1/pats?limit=${badLimit}`)
          .set("Authorization", `Bearer ${adminToken}`)
          .set("X-Tenant-ID", tenantId);

        expect(patRes.status).toBe(422);
        expect(patRes.body.code).toBe("VALIDATION_ERROR");

        const whRes = await request(app)
          .get(`/api/v1/webhooks?limit=${badLimit}`)
          .set("Authorization", `Bearer ${adminToken}`)
          .set("X-Tenant-ID", tenantId);

        expect(whRes.status).toBe(422);
        expect(whRes.body.code).toBe("VALIDATION_ERROR");
      }
    });

    it("should enforce Idempotency-Key on POST /api/v1/pats and POST /api/v1/webhooks without cross-route collision", async () => {
      const sharedIdempotencyKey = uuidv7();

      // 1. Mint PAT with Idempotency-Key -> 201 Created
      const patCreate1 = await request(app)
        .post("/api/v1/pats")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .set("Idempotency-Key", sharedIdempotencyKey)
        .send({ name: "Idempotent CI Token", scopes: ["tasks:read"] });

      expect(patCreate1.status).toBe(201);
      expect(patCreate1.headers["x-cache-lookup"]).toBeUndefined();

      // 2. Retry exact same PAT request -> not executed again, and the raw token is never
      //    replayed: the store keeps the outcome only.
      const patCreate2 = await request(app)
        .post("/api/v1/pats")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .set("Idempotency-Key", sharedIdempotencyKey)
        .send({ scopes: ["tasks:read"], name: "Idempotent CI Token" });

      expect(patCreate2.status).toBe(409);
      expect(patCreate2.body.code).toBe("IDEMPOTENT_REPLAY_SECRET_WITHHELD");
      expect(JSON.stringify(patCreate2.body)).not.toContain(patCreate1.body.data.pat.rawToken);
      const sameName = await withTenantTransaction(tenantId, (client) =>
        client.query<{ count: string }>(
          "SELECT count(*) FROM personal_access_tokens WHERE tenant_id = $1 AND name = $2",
          [tenantId, "Idempotent CI Token"],
        ),
      );
      expect(Number(sameName.rows[0]!.count)).toBe(1);

      const patStoreKeys = await redis.keys(
        `idempotency:*:POST:/api/v1/pats::${sharedIdempotencyKey}`,
      );
      expect(patStoreKeys).toHaveLength(1);
      const patStored = (await redis.get(patStoreKeys[0]!))!;
      expect(patStored).not.toContain(patCreate1.body.data.pat.rawToken);
      expect(JSON.parse(patStored)).not.toHaveProperty("body");

      // 3. Reusing same key with different PAT payload -> 422 payload mismatch
      const patMismatch = await request(app)
        .post("/api/v1/pats")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .set("Idempotency-Key", sharedIdempotencyKey)
        .send({ name: "Different Token Name", scopes: ["tasks:write"] });

      expect(patMismatch.status).toBe(422);
      expect(patMismatch.body.code).toBe("IDEMPOTENCY_KEY_PAYLOAD_MISMATCH");

      // 4. Reusing the exact same Idempotency-Key on POST /api/v1/webhooks must NOT collide
      const whCreate1 = await request(app)
        .post("/api/v1/webhooks")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .set("Idempotency-Key", sharedIdempotencyKey)
        .send({ url: "https://example.com/idempotent-hook", events: ["task.created"] });

      expect(whCreate1.status).toBe(201);
      expect(whCreate1.headers["x-cache-lookup"]).toBeUndefined();

      // 5. Retry webhook creation -> not executed again; the signing secret isn't stored
      const whCreate2 = await request(app)
        .post("/api/v1/webhooks")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .set("Idempotency-Key", sharedIdempotencyKey)
        .send({ events: ["task.created"], url: "https://example.com/idempotent-hook" });

      expect(whCreate2.status).toBe(409);
      expect(whCreate2.body.code).toBe("IDEMPOTENT_REPLAY_SECRET_WITHHELD");
      const whStoreKeys = await redis.keys(
        `idempotency:*:POST:/api/v1/webhooks::${sharedIdempotencyKey}`,
      );
      expect(whStoreKeys).toHaveLength(1);
      expect(JSON.parse((await redis.get(whStoreKeys[0]!))!)).not.toHaveProperty("body");
      const sameUrl = await withTenantTransaction(tenantId, (client) =>
        client.query<{ count: string }>(
          "SELECT count(*) FROM webhook_subscriptions WHERE tenant_id = $1 AND url = $2",
          [tenantId, "https://example.com/idempotent-hook"],
        ),
      );
      expect(Number(sameUrl.rows[0]!.count)).toBe(1);
    });

    it("should paginate GET /api/v1/pats and GET /api/v1/webhooks using keyset cursors", async () => {
      const seenPatIds: string[] = [];
      let patCursor: string | null = null;
      do {
        const url: string = patCursor
          ? `/api/v1/pats?limit=1&cursor=${patCursor}`
          : "/api/v1/pats?limit=1";
        const res = await request(app)
          .get(url)
          .set("Authorization", `Bearer ${adminToken}`)
          .set("X-Tenant-ID", tenantId);

        expect(res.status).toBe(200);
        expect(res.body.data.pats.length).toBeLessThanOrEqual(1);
        for (const pat of res.body.data.pats as Array<{ id: string }>) {
          seenPatIds.push(pat.id);
        }
        patCursor = res.body.data.pageInfo.hasNextPage
          ? (res.body.data.pageInfo.endCursor as string)
          : null;
      } while (patCursor);

      expect(seenPatIds.length).toBeGreaterThanOrEqual(2);
      expect(new Set(seenPatIds).size).toBe(seenPatIds.length);

      const seenWebhookIds: string[] = [];
      let whCursor: string | null = null;
      do {
        const url: string = whCursor
          ? `/api/v1/webhooks?limit=1&cursor=${whCursor}`
          : "/api/v1/webhooks?limit=1";
        const res = await request(app)
          .get(url)
          .set("Authorization", `Bearer ${adminToken}`)
          .set("X-Tenant-ID", tenantId);

        expect(res.status).toBe(200);
        expect(res.body.data.subscriptions.length).toBeLessThanOrEqual(1);
        for (const sub of res.body.data.subscriptions as Array<{ id: string }>) {
          seenWebhookIds.push(sub.id);
        }
        whCursor = res.body.data.pageInfo.hasNextPage
          ? (res.body.data.pageInfo.endCursor as string)
          : null;
      } while (whCursor);

      expect(seenWebhookIds.length).toBeGreaterThanOrEqual(2);
      expect(new Set(seenWebhookIds).size).toBe(seenWebhookIds.length);
    });
  });
});
