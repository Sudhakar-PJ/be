import request from "supertest";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { pool } from "../../src/config/database";
import { redis } from "../../src/config/redis";

describe(
  "Sprint 15: Public API Scopes, Tiered Rate Limiting & OpenAPI 3.1",
  { timeout: 30000 },
  () => {
    const password = "StrongPassword123!";
    const stamp = Date.now();
    const freeTenantId = uuidv7();
    const proTenantId = uuidv7();
    const entTenantId = uuidv7();
    const adminEmail = `s15_admin_${stamp}@example.com`;

    let adminId: string;
    let adminToken: string;

    beforeAll(async () => {
      await pool.query(
        `INSERT INTO tenants (id, name, slug, plan) VALUES
       ($1, 'Free Corp', $4, 'FREE'),
       ($2, 'Pro Corp', $5, 'PRO'),
       ($3, 'Ent Corp', $6, 'ENTERPRISE')`,
        [
          freeTenantId,
          proTenantId,
          entTenantId,
          `free-corp-${stamp}`,
          `pro-corp-${stamp}`,
          `ent-corp-${stamp}`,
        ],
      );

      const signup = await request(app).post("/api/v1/auth/signup").send({
        email: adminEmail,
        password,
        fullName: "Sprint15 Admin",
      });
      adminId = signup.body.data.user.id as string;
      adminToken = signup.body.data.accessToken as string;

      await pool.query(
        `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES
       ($1, $4, 'ADMIN'), ($2, $4, 'ADMIN'), ($3, $4, 'ADMIN')`,
        [freeTenantId, proTenantId, entTenantId, adminId],
      );
    });

    beforeEach(async () => {
      const keys = await redis.keys("rl:*");
      if (keys.length > 0) await redis.del(...keys);
    });

    afterAll(async () => {
      await pool.query("DELETE FROM tenants WHERE id IN ($1, $2, $3)", [
        freeTenantId,
        proTenantId,
        entTenantId,
      ]);
      await pool.query("DELETE FROM users WHERE id = $1", [adminId]);
    });

    it("1. Enforces expanded PAT scope algebra (issues:read/write & webhooks:admin)", async () => {
      // Mint PAT with issues:read
      const patReadRes = await request(app)
        .post("/api/v1/pats")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", freeTenantId)
        .send({ name: "Issues Reader", scopes: ["issues:read"] });
      expect(patReadRes.status).toBe(201);
      const issuesReadToken = patReadRes.body.data.pat.rawToken as string;

      // Allowed: GET /api/v1/tasks
      const listTasks = await request(app)
        .get("/api/v1/tasks")
        .set("Authorization", `Bearer ${issuesReadToken}`);
      expect(listTasks.status).toBe(200);

      // Blocked: POST /api/v1/tasks (requires tasks:write)
      const createTask = await request(app)
        .post("/api/v1/tasks")
        .set("Authorization", `Bearer ${issuesReadToken}`)
        .send({ projectId: uuidv7(), title: "Should Fail" });
      expect(createTask.status).toBe(403);

      // Mint PAT with webhooks:admin -> implies webhooks:read & webhooks:write
      const patWhRes = await request(app)
        .post("/api/v1/pats")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", freeTenantId)
        .send({ name: "Webhook Admin", scopes: ["webhooks:admin"] });
      expect(patWhRes.status).toBe(201);
      const whAdminToken = patWhRes.body.data.pat.rawToken as string;

      const listWh = await request(app)
        .get("/api/v1/webhooks")
        .set("Authorization", `Bearer ${whAdminToken}`);
      expect(listWh.status).toBe(200);
    });

    it("2. Applies subscription-tiered rate limits (FREE=300 reads/60 writes, PRO=600, ENTERPRISE=3000) and blocks at limit", async () => {
      const freeRes = await request(app)
        .get("/api/v1/projects")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", freeTenantId);
      expect(freeRes.status).toBe(200);
      expect(freeRes.headers["ratelimit-limit"]).toBe("300");
      expect(freeRes.headers["ratelimit-remaining"]).toBe("299");

      const freeWrite = await request(app)
        .post("/api/v1/projects")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", freeTenantId)
        .send({ name: "Tier write", key: `TW${String(Date.now()).slice(-4)}` });
      expect(freeWrite.status).toBe(201);
      expect(freeWrite.headers["ratelimit-limit"]).toBe("60");
      expect(freeWrite.headers["ratelimit-remaining"]).toBe("59");

      const proRes = await request(app)
        .get("/api/v1/projects")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", proTenantId);
      expect(proRes.status).toBe(200);
      expect(proRes.headers["ratelimit-limit"]).toBe("600");
      expect(proRes.headers["ratelimit-remaining"]).toBe("599");

      const entRes = await request(app)
        .get("/api/v1/projects")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", entTenantId);
      expect(entRes.status).toBe(200);
      expect(entRes.headers["ratelimit-limit"]).toBe("3000");
      expect(entRes.headers["ratelimit-remaining"]).toBe("2999");

      // Saturate the FREE write bucket: writes are refused, reads still served.
      // FREE workspaces share one bucket per tenant (not per identity).
      const tierKey = `rl:tier:${freeTenantId}:tenant`;
      const now = Date.now();
      const pipeline = redis.pipeline();
      for (let i = 0; i < 59; i++) {
        pipeline.zadd(tierKey, now, `${now}:seed:${i}`);
      }
      await pipeline.exec();

      const blockedWrite = await request(app)
        .post("/api/v1/projects")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", freeTenantId)
        .send({ name: "Tier blocked", key: "TWBLK" });
      expect(blockedWrite.status).toBe(429);
      expect(blockedWrite.headers["retry-after"]).toBeDefined();
      const stillReads = await request(app)
        .get("/api/v1/projects")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", freeTenantId);
      expect(stillReads.status).toBe(200);

      // Then the read bucket.
      const readKey = `rl:tier:read:${freeTenantId}:tenant`;
      const readPipeline = redis.pipeline();
      for (let i = 0; i < 300; i++) {
        readPipeline.zadd(readKey, now, `${now}:read:${i}`);
      }
      await readPipeline.exec();
      const blockedRead = await request(app)
        .get("/api/v1/projects")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", freeTenantId);
      expect(blockedRead.status).toBe(429);
    });

    it("3. Serves automated OpenAPI 3.1 JSON spec at /openapi.json and Swagger UI at /docs/", async () => {
      const specRes = await request(app).get("/openapi.json");
      expect(specRes.status).toBe(200);
      expect(specRes.body.openapi).toBe("3.1.0");
      expect(specRes.body.paths["/api/v1/tasks"]).toBeDefined();
      expect(specRes.body.paths["/api/v1/custom-fields"]).toBeDefined();
      expect(specRes.body.components.securitySchemes.BearerAuth).toBeDefined();

      const docsRes = await request(app).get("/docs/");
      expect(docsRes.status).toBe(200);
      expect(docsRes.headers["content-type"]).toContain("text/html");
      expect(docsRes.text).toContain("Swagger UI");
    });
  },
);
