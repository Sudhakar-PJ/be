import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { uuidv7 } from "uuidv7";
import { app } from "../../src/app";
import { pool, withTenantTransaction } from "../../src/config/database";
import { redis } from "../../src/config/redis";
import { outboxRelayService } from "../../src/services/outbox-relay.service";

describe(
  "Milestone 2: Multi-Tenancy & Row-Level Security Adversarial Suite",
  { timeout: 30000 },
  () => {
    // Test Tenants
    const tenantAlphaId = uuidv7();
    const tenantBetaId = uuidv7();

    // Test Users
    let userAlphaToken: string;
    let userBetaToken: string;
    let userViewerToken: string;
    let userMemberToken: string;
    let userAlphaId: string;

    let projectAlphaId: string;

    beforeAll(async () => {
      // 1. Create Tenant Alpha and Tenant Beta in Postgres
      await pool.query(
        `INSERT INTO tenants (id, name, slug) VALUES 
       ($1, 'Alpha Corp', 'alpha-corp'),
       ($2, 'Beta Ltd', 'beta-ltd')`,
        [tenantAlphaId, tenantBetaId],
      );

      // 2. Register User Alpha (Owner of Alpha)
      const signupAlpha = await request(app)
        .post("/api/v1/auth/signup")
        .send({
          email: `alpha_${Date.now()}@example.com`,
          password: "StrongPassword123!",
          fullName: "Alpha Owner",
        });
      userAlphaToken = signupAlpha.body.data.accessToken;
      userAlphaId = signupAlpha.body.data.user.id;

      // 3. Register User Beta (Owner of Beta)
      const signupBeta = await request(app)
        .post("/api/v1/auth/signup")
        .send({
          email: `beta_${Date.now()}@example.com`,
          password: "StrongPassword123!",
          fullName: "Beta Owner",
        });
      userBetaToken = signupBeta.body.data.accessToken;
      const userBetaId = signupBeta.body.data.user.id;

      // 4. Register User Viewer (Viewer in Alpha)
      const signupViewer = await request(app)
        .post("/api/v1/auth/signup")
        .send({
          email: `viewer_${Date.now()}@example.com`,
          password: "StrongPassword123!",
          fullName: "Alpha Viewer",
        });
      userViewerToken = signupViewer.body.data.accessToken;
      const userViewerId = signupViewer.body.data.user.id;

      // 5. Register User Member (Member in Alpha)
      const signupMember = await request(app)
        .post("/api/v1/auth/signup")
        .send({
          email: `member_${Date.now()}@example.com`,
          password: "StrongPassword123!",
          fullName: "Alpha Member",
        });
      userMemberToken = signupMember.body.data.accessToken;
      const userMemberId = signupMember.body.data.user.id;

      // 6. Assign Tenant Memberships
      await pool.query(
        `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES 
       ($1, $2, 'OWNER'),
       ($3, $4, 'OWNER'),
       ($1, $5, 'VIEWER'),
       ($1, $6, 'MEMBER')`,
        [tenantAlphaId, userAlphaId, tenantBetaId, userBetaId, userViewerId, userMemberId],
      );
    }, 30000);

    afterAll(async () => {
      await outboxRelayService.stopPolling();
      // Clean up test data
      await pool.query(`DELETE FROM tenants WHERE id IN ($1, $2)`, [tenantAlphaId, tenantBetaId]);
      await pool.end();
      await redis.quit();
    });

    // ===========================================================================
    // 1. Guard Rails: Missing / Invalid Headers
    // ===========================================================================
    describe("Authentication & Tenancy Guard Rails", () => {
      it("should reject requests without Authorization Bearer header with 401", async () => {
        const res = await request(app).get("/api/v1/projects").set("X-Tenant-ID", tenantAlphaId);

        expect(res.status).toBe(401);
        expect(res.body.code).toBe("MISSING_TOKEN");
      });

      it("should reject requests without X-Tenant-ID header with 400", async () => {
        const res = await request(app)
          .get("/api/v1/projects")
          .set("Authorization", `Bearer ${userAlphaToken}`);

        expect(res.status).toBe(400);
        expect(res.body.code).toBe("MISSING_TENANT_HEADER");
      });

      it("should reject requests with invalid UUID in X-Tenant-ID with 400", async () => {
        const res = await request(app)
          .get("/api/v1/projects")
          .set("Authorization", `Bearer ${userAlphaToken}`)
          .set("X-Tenant-ID", "not-a-valid-uuid");

        expect(res.status).toBe(400);
        expect(res.body.code).toBe("INVALID_TENANT_ID");
      });

      it("should reject a user trying to access a tenant they do NOT belong to with 403", async () => {
        // User Alpha tries to masquerade into Tenant Beta
        const res = await request(app)
          .get("/api/v1/projects")
          .set("Authorization", `Bearer ${userAlphaToken}`)
          .set("X-Tenant-ID", tenantBetaId);

        expect(res.status).toBe(403);
        expect(res.body.code).toBe("TENANT_ACCESS_DENIED");
      });
    });

    // ===========================================================================
    // 2. Project Creation & Tenant-Scoped Key Uniqueness
    // ===========================================================================
    describe("POST /api/v1/projects", () => {
      it("should allow Tenant Alpha OWNER to create Project A with key 'CORE'", async () => {
        const res = await request(app)
          .post("/api/v1/projects")
          .set("Authorization", `Bearer ${userAlphaToken}`)
          .set("X-Tenant-ID", tenantAlphaId)
          .send({
            name: "Alpha Core Engine",
            key: "CORE",
            description: "Internal core engine for Alpha",
          });

        expect(res.status).toBe(201);
        expect(res.body.status).toBe("success");
        expect(res.body.data.project.name).toBe("Alpha Core Engine");
        expect(res.body.data.project.key).toBe("CORE");
        expect(res.body.data.project.tenantId).toBe(tenantAlphaId);

        projectAlphaId = res.body.data.project.id;
      });

      it("should reject duplicate project key 'CORE' within Tenant Alpha with 409 Conflict", async () => {
        const res = await request(app)
          .post("/api/v1/projects")
          .set("Authorization", `Bearer ${userAlphaToken}`)
          .set("X-Tenant-ID", tenantAlphaId)
          .send({
            name: "Another Alpha Project",
            key: "CORE",
          });

        expect(res.status).toBe(409);
        expect(res.body.code).toBe("PROJECT_KEY_ALREADY_EXISTS");
      });

      it("should allow Tenant Beta to create project with same key 'CORE' (Workspace-Scoped)", async () => {
        const res = await request(app)
          .post("/api/v1/projects")
          .set("Authorization", `Bearer ${userBetaToken}`)
          .set("X-Tenant-ID", tenantBetaId)
          .send({
            name: "Beta Core Engine",
            key: "CORE",
          });

        expect(res.status).toBe(201);
        expect(res.body.data.project.tenantId).toBe(tenantBetaId);
      });
    });

    // ===========================================================================
    // 3. PostgreSQL Row-Level Security: Cross-Tenant Isolation
    // ===========================================================================
    describe("PostgreSQL RLS Multi-Tenant Isolation Enforcement", () => {
      it("Tenant Beta listing projects should NEVER see Tenant Alpha's project", async () => {
        const res = await request(app)
          .get("/api/v1/projects")
          .set("Authorization", `Bearer ${userBetaToken}`)
          .set("X-Tenant-ID", tenantBetaId);

        expect(res.status).toBe(200);
        const projects = res.body.data.projects;
        const alphaProjectFound = projects.some((p: { id: string }) => p.id === projectAlphaId);
        expect(alphaProjectFound).toBe(false);
      });

      it("Tenant Beta attempting to GET Tenant Alpha project by direct ID should return 404", async () => {
        const res = await request(app)
          .get(`/api/v1/projects/${projectAlphaId}`)
          .set("Authorization", `Bearer ${userBetaToken}`)
          .set("X-Tenant-ID", tenantBetaId);

        expect(res.status).toBe(404);
        expect(res.body.code).toBe("PROJECT_NOT_FOUND");
      });

      it("Tenant Beta attempting to PATCH Tenant Alpha project by direct ID should return 404", async () => {
        const res = await request(app)
          .patch(`/api/v1/projects/${projectAlphaId}`)
          .set("Authorization", `Bearer ${userBetaToken}`)
          .set("X-Tenant-ID", tenantBetaId)
          .send({ name: "Hacked by Beta" });

        expect(res.status).toBe(404);
        expect(res.body.code).toBe("PROJECT_NOT_FOUND");
      });

      it("Tenant Beta attempting to DELETE Tenant Alpha project by direct ID should return 404", async () => {
        const res = await request(app)
          .delete(`/api/v1/projects/${projectAlphaId}`)
          .set("Authorization", `Bearer ${userBetaToken}`)
          .set("X-Tenant-ID", tenantBetaId);

        expect(res.status).toBe(404);
        expect(res.body.code).toBe("PROJECT_NOT_FOUND");
      });
    });

    // ===========================================================================
    // 4. RBAC Hierarchy Enforcement (VIEWER < MEMBER < ADMIN < OWNER)
    // ===========================================================================
    describe("RBAC Permissions Hierarchy", () => {
      it("VIEWER can list projects", async () => {
        const res = await request(app)
          .get("/api/v1/projects")
          .set("Authorization", `Bearer ${userViewerToken}`)
          .set("X-Tenant-ID", tenantAlphaId);

        expect(res.status).toBe(200);
      });

      it("VIEWER cannot create a project (requires MEMBER) -> 403 Forbidden", async () => {
        const res = await request(app)
          .post("/api/v1/projects")
          .set("Authorization", `Bearer ${userViewerToken}`)
          .set("X-Tenant-ID", tenantAlphaId)
          .send({
            name: "Viewer Illegal Project",
            key: "VIEW1",
          });

        expect(res.status).toBe(403);
        expect(res.body.code).toBe("INSUFFICIENT_PERMISSIONS");
      });

      it("MEMBER can create a project -> 201 Created", async () => {
        const res = await request(app)
          .post("/api/v1/projects")
          .set("Authorization", `Bearer ${userMemberToken}`)
          .set("X-Tenant-ID", tenantAlphaId)
          .send({
            name: "Member Project",
            key: "MEMB1",
          });

        expect(res.status).toBe(201);
      });

      it("MEMBER cannot delete a project (requires ADMIN) -> 403 Forbidden", async () => {
        const res = await request(app)
          .delete(`/api/v1/projects/${projectAlphaId}`)
          .set("Authorization", `Bearer ${userMemberToken}`)
          .set("X-Tenant-ID", tenantAlphaId);

        expect(res.status).toBe(403);
        expect(res.body.code).toBe("INSUFFICIENT_PERMISSIONS");
      });

      it("OWNER / ADMIN can delete a project -> 204 No Content", async () => {
        const res = await request(app)
          .delete(`/api/v1/projects/${projectAlphaId}`)
          .set("Authorization", `Bearer ${userAlphaToken}`)
          .set("X-Tenant-ID", tenantAlphaId);

        expect(res.status).toBe(204);

        // The audit entry names the owner who deleted it (was recorded as actor null).
        await outboxRelayService.trigger();
        const auditRows = await withTenantTransaction(tenantAlphaId, async (client) => {
          const r = await client.query<{ actor_id: string | null }>(
            `SELECT actor_id FROM audit_logs
             WHERE tenant_id = $1 AND action = 'project.deleted' AND resource_id = $2`,
            [tenantAlphaId, projectAlphaId],
          );
          return r.rows;
        });
        expect(auditRows).toEqual([{ actor_id: userAlphaId }]);

        // Verify it is gone
        const verifyRes = await request(app)
          .get(`/api/v1/projects/${projectAlphaId}`)
          .set("Authorization", `Bearer ${userAlphaToken}`)
          .set("X-Tenant-ID", tenantAlphaId);

        expect(verifyRes.status).toBe(404);
      });
    });

    // ===========================================================================
    // 5. Bounded Keyset Pagination & Project Idempotency (Phase 0.12 & 0.13)
    // ===========================================================================
    describe("Bounded Keyset Pagination & Project Idempotency", () => {
      it("should reject invalid limit query parameters on GET /api/v1/projects with 422", async () => {
        for (const badLimit of ["abc", "0", "101"]) {
          const res = await request(app)
            .get(`/api/v1/projects?limit=${badLimit}`)
            .set("Authorization", `Bearer ${userViewerToken}`)
            .set("X-Tenant-ID", tenantAlphaId);

          expect(res.status).toBe(422);
          expect(res.body.code).toBe("VALIDATION_ERROR");
        }
      });

      it("should enforce Idempotency-Key on POST /api/v1/projects and paginate with keyset cursors", async () => {
        const projectIdemKey = uuidv7();

        const create1 = await request(app)
          .post("/api/v1/projects")
          .set("Authorization", `Bearer ${userMemberToken}`)
          .set("X-Tenant-ID", tenantAlphaId)
          .set("Idempotency-Key", projectIdemKey)
          .send({
            name: "Idempotent Project 1",
            key: "IDEM1",
          });

        expect(create1.status).toBe(201);
        const idemProject1Id = create1.body.data.project.id as string;

        // Exact retry -> replays cached 201 instead of 409 PROJECT_KEY_ALREADY_EXISTS
        const createRetry = await request(app)
          .post("/api/v1/projects")
          .set("Authorization", `Bearer ${userMemberToken}`)
          .set("X-Tenant-ID", tenantAlphaId)
          .set("Idempotency-Key", projectIdemKey)
          .send({
            key: "IDEM1",
            name: "Idempotent Project 1",
          });

        expect(createRetry.status).toBe(201);
        expect(createRetry.headers["x-cache-lookup"]).toBe("HIT-IDEMPOTENT");
        expect(createRetry.body.data.project.id).toBe(idemProject1Id);

        // Payload mismatch -> 422
        const mismatchRes = await request(app)
          .post("/api/v1/projects")
          .set("Authorization", `Bearer ${userMemberToken}`)
          .set("X-Tenant-ID", tenantAlphaId)
          .set("Idempotency-Key", projectIdemKey)
          .send({
            name: "Different Project",
            key: "IDEM9",
          });

        expect(mismatchRes.status).toBe(422);
        expect(mismatchRes.body.code).toBe("IDEMPOTENCY_KEY_PAYLOAD_MISMATCH");

        // Create a second project so there are >= 2 projects to paginate across with limit=1
        const create2 = await request(app)
          .post("/api/v1/projects")
          .set("Authorization", `Bearer ${userMemberToken}`)
          .set("X-Tenant-ID", tenantAlphaId)
          .send({
            name: "Paginated Project 2",
            key: "IDEM2",
          });

        expect(create2.status).toBe(201);
        const idemProject2Id = create2.body.data.project.id as string;

        const seenIds: string[] = [];
        let cursor: string | null = null;
        do {
          const url: string = cursor
            ? `/api/v1/projects?limit=1&cursor=${cursor}`
            : "/api/v1/projects?limit=1";
          const pageRes = await request(app)
            .get(url)
            .set("Authorization", `Bearer ${userViewerToken}`)
            .set("X-Tenant-ID", tenantAlphaId);

          expect(pageRes.status).toBe(200);
          expect(pageRes.body.data.projects.length).toBeLessThanOrEqual(1);
          for (const proj of pageRes.body.data.projects as Array<{ id: string }>) {
            seenIds.push(proj.id);
          }

          cursor = pageRes.body.data.pageInfo.hasNextPage
            ? (pageRes.body.data.pageInfo.endCursor as string)
            : null;
        } while (cursor);

        expect(seenIds).toContain(idemProject1Id);
        expect(seenIds).toContain(idemProject2Id);
        expect(new Set(seenIds).size).toBe(seenIds.length);
      });
    });
  },
);
