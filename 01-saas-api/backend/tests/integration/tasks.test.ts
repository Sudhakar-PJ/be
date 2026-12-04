import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { uuidv7 } from "uuidv7";
import { app } from "../../src/app";
import { pool, withTenantTransaction } from "../../src/config/database";
import { redis } from "../../src/config/redis";
import express from "express";
import { idempotency } from "../../src/middleware/idempotency";

describe(
  "Milestone 3: Task Engine, Keyset Pagination, OCC & Idempotency",
  { timeout: 30000 },
  () => {
    // Test Tenancy & Project
    const tenantId = uuidv7();
    const otherTenantId = uuidv7();
    const projectId = uuidv7();

    let memberToken: string;
    let viewerToken: string;

    let createdTaskId: string;
    let task1Id: string;
    let task2Id: string;

    beforeAll(async () => {
      // 1. Create Tenants in PostgreSQL
      await pool.query(
        `INSERT INTO tenants (id, name, slug) VALUES 
       ($1, 'Task Corp', 'task-corp'),
       ($2, 'Other Corp', 'other-corp')`,
        [tenantId, otherTenantId],
      );

      // 2. Register Member User
      const signupMember = await request(app)
        .post("/api/v1/auth/signup")
        .send({
          email: `task_member_${Date.now()}@example.com`,
          password: "StrongPassword123!",
          fullName: "Task Member",
        });
      memberToken = signupMember.body.data.accessToken;
      const memberId = signupMember.body.data.user.id;

      // 3. Register Viewer User
      const signupViewer = await request(app)
        .post("/api/v1/auth/signup")
        .send({
          email: `task_viewer_${Date.now()}@example.com`,
          password: "StrongPassword123!",
          fullName: "Task Viewer",
        });
      viewerToken = signupViewer.body.data.accessToken;
      const viewerId = signupViewer.body.data.user.id;

      // 4. Assign Memberships
      await pool.query(
        `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES 
       ($1, $2, 'MEMBER'),
       ($1, $3, 'VIEWER')`,
        [tenantId, memberId, viewerId],
      );

      // 5. Create a Project in the Tenant (RLS-scoped)
      await withTenantTransaction(tenantId, (client) =>
        client.query(
          `INSERT INTO projects (id, tenant_id, name, key, created_by) VALUES
         ($1, $2, 'Task Engine Project', 'TASK', $3)`,
          [projectId, tenantId, memberId],
        ),
      );
    }, 30000);

    afterAll(async () => {
      await pool.query(`DELETE FROM tenants WHERE id IN ($1, $2)`, [tenantId, otherTenantId]);
      await pool.end();
      await redis.quit();
    });

    // ===========================================================================
    // 1. Sequential Numbering & Creation
    // ===========================================================================
    describe("Task Creation & Sequential Project Numbering", () => {
      it("should reject creating task for a non-existent or foreign project with 404", async () => {
        const res = await request(app)
          .post("/api/v1/tasks")
          .set("Authorization", `Bearer ${memberToken}`)
          .set("X-Tenant-ID", otherTenantId) // Other tenant cannot see this projectId
          .send({
            projectId,
            title: "Illegal Foreign Task",
          });

        // 403 because member is not in otherTenant, or 404 if tenant doesn't have project
        expect([403, 404]).toContain(res.status);
      });

      it("should create Task 1 and assign sequence number 1", async () => {
        const res = await request(app)
          .post("/api/v1/tasks")
          .set("Authorization", `Bearer ${memberToken}`)
          .set("X-Tenant-ID", tenantId)
          .send({
            projectId,
            title: "Implement database connection pooling",
            description: "Configure Neon SSL and pool limits",
            priority: "HIGH",
          });

        expect(res.status).toBe(201);
        expect(res.body.data.task.number).toBe(1);
        expect(res.body.data.task.version).toBe(1);
        expect(res.body.data.task.status).toBe("TODO");

        createdTaskId = res.body.data.task.id;
        task1Id = res.body.data.task.id;
      });

      it("should sequentially assign number 2 and 3 to subsequent tasks", async () => {
        const res2 = await request(app)
          .post("/api/v1/tasks")
          .set("Authorization", `Bearer ${memberToken}`)
          .set("X-Tenant-ID", tenantId)
          .send({
            projectId,
            title: "Build Redis token bucket rate limiter",
            description: "High-throughput token sliding window in Redis",
          });

        const res3 = await request(app)
          .post("/api/v1/tasks")
          .set("Authorization", `Bearer ${memberToken}`)
          .set("X-Tenant-ID", tenantId)
          .send({
            projectId,
            title: "Benchmark keyset pagination performance",
            description: "Compare OFFSET cliff vs keyset binary seek",
          });

        expect(res2.body.data.task.number).toBe(2);
        expect(res3.body.data.task.number).toBe(3);

        task2Id = res2.body.data.task.id;
      });
    });

    // ===========================================================================
    // 2. Keyset (Cursor-Based) Pagination
    // ===========================================================================
    describe("Keyset Cursor Pagination (LIMIT + 1)", () => {
      let nextCursor: string;

      it("should fetch page 1 with limit=2 and return hasNextPage: true with endCursor", async () => {
        const res = await request(app)
          .get("/api/v1/tasks?limit=2")
          .set("Authorization", `Bearer ${viewerToken}`)
          .set("X-Tenant-ID", tenantId);

        expect(res.status).toBe(200);
        expect(res.body.data.items).toHaveLength(2);
        expect(res.body.data.pageInfo.hasNextPage).toBe(true);
        expect(res.body.data.pageInfo.endCursor).toBeDefined();

        nextCursor = res.body.data.pageInfo.endCursor;
      });

      it("should fetch page 2 using cursor and return remaining task with hasNextPage: false", async () => {
        const res = await request(app)
          .get(`/api/v1/tasks?limit=2&cursor=${nextCursor}`)
          .set("Authorization", `Bearer ${viewerToken}`)
          .set("X-Tenant-ID", tenantId);

        expect(res.status).toBe(200);
        expect(res.body.data.items.length).toBeGreaterThanOrEqual(1);
        expect(res.body.data.pageInfo.hasNextPage).toBe(false);
      });

      it("should reject tampered or invalid cursor with 400 Bad Request", async () => {
        const res = await request(app)
          .get("/api/v1/tasks?cursor=malformed_tampered_base64_string")
          .set("Authorization", `Bearer ${viewerToken}`)
          .set("X-Tenant-ID", tenantId);

        expect(res.status).toBe(400);
        expect(res.body.code).toBe("INVALID_PAGINATION_CURSOR");
      });
      it("should paginate all 50 same-timestamp rows with limit=7 without skipping same-millisecond rows", async () => {
        const bulkProjectId = uuidv7();

        await withTenantTransaction(tenantId, async (client) => {
          const creatorRes = await client.query<{ created_by: string }>(
            `SELECT created_by FROM projects WHERE id = $1`,
            [projectId],
          );
          const creatorId = creatorRes.rows[0]!.created_by;

          await client.query(
            `INSERT INTO projects (id, tenant_id, name, key, created_by)
             VALUES ($1, $2, 'Bulk Precision Proj', 'BULK', $3)`,
            [bulkProjectId, tenantId, creatorId],
          );

          // Single SQL statement -> every row gets the EXACT same microsecond created_at
          const ids = Array.from({ length: 50 }, () => uuidv7());
          await client.query(
            `INSERT INTO tasks (id, tenant_id, project_id, number, title, created_by)
             SELECT
               unnest($1::uuid[]),
               $2,
               $3,
               generate_series(1, 50),
               'Bulk Task ' || generate_series(1, 50),
               $4`,
            [ids, tenantId, bulkProjectId, creatorId],
          );
        });

        const seenIds: string[] = [];
        let cursor: string | null = null;
        let pageCount = 0;

        do {
          const queryUrl: string = cursor
            ? `/api/v1/tasks?projectId=${bulkProjectId}&limit=7&cursor=${cursor}`
            : `/api/v1/tasks?projectId=${bulkProjectId}&limit=7`;

          const pageRes = await request(app)
            .get(queryUrl)
            .set("Authorization", `Bearer ${viewerToken}`)
            .set("X-Tenant-ID", tenantId);

          expect(pageRes.status).toBe(200);
          for (const item of pageRes.body.data.items as Array<{ id: string }>) {
            seenIds.push(item.id);
          }

          cursor = pageRes.body.data.pageInfo.hasNextPage
            ? (pageRes.body.data.pageInfo.endCursor as string)
            : null;
          pageCount++;
        } while (cursor);

        // 50 items / 7 per page = 8 pages (7*7 + 1)
        expect(pageCount).toBe(8);
        expect(seenIds).toHaveLength(50);
        expect(new Set(seenIds).size).toBe(50);
      });
    });

    // ===========================================================================
    // 3. PostgreSQL Full-Text Search (TSVECTOR + GIN)
    // ===========================================================================
    describe("Full-Text Search Engine", () => {
      it("should find task matching search query in description", async () => {
        const res = await request(app)
          .get("/api/v1/tasks?search=pooling")
          .set("Authorization", `Bearer ${viewerToken}`)
          .set("X-Tenant-ID", tenantId);

        expect(res.status).toBe(200);
        expect(res.body.data.items.length).toBeGreaterThanOrEqual(1);
        expect(res.body.data.items[0].id).toBe(task1Id);
      });

      it("should find task using natural websearch syntax", async () => {
        const res = await request(app)
          .get('/api/v1/tasks?search="sliding window"')
          .set("Authorization", `Bearer ${viewerToken}`)
          .set("X-Tenant-ID", tenantId);

        expect(res.status).toBe(200);
        expect(res.body.data.items.length).toBeGreaterThanOrEqual(1);
        expect(res.body.data.items[0].id).toBe(task2Id);
      });
    });

    // ===========================================================================
    // 4. Optimistic Concurrency Control (OCC)
    // ===========================================================================
    describe("Optimistic Concurrency Control (OCC)", () => {
      it("should update task when version matches and increment version to 2", async () => {
        const res = await request(app)
          .patch(`/api/v1/tasks/${createdTaskId}`)
          .set("Authorization", `Bearer ${memberToken}`)
          .set("X-Tenant-ID", tenantId)
          .send({
            version: 1, // Current DB version is 1
            status: "IN_PROGRESS",
            title: "Implement database connection pooling (Started)",
          });

        expect(res.status).toBe(200);
        expect(res.body.data.task.version).toBe(2);
        expect(res.body.data.task.status).toBe("IN_PROGRESS");
      });

      it("should reject concurrent update with stale version 1 with 409 Conflict", async () => {
        // Simulates User B who loaded the page when version was 1, unaware User A bumped it to 2
        const res = await request(app)
          .patch(`/api/v1/tasks/${createdTaskId}`)
          .set("Authorization", `Bearer ${memberToken}`)
          .set("X-Tenant-ID", tenantId)
          .send({
            version: 1, // Stale version!
            status: "DONE",
          });

        expect(res.status).toBe(409);
        expect(res.body.code).toBe("TASK_CONCURRENCY_CONFLICT");
      });
    });

    // ===========================================================================
    // 5. Redis Atomic Idempotency Guard
    // ===========================================================================
    describe("Redis Atomic Idempotency (Idempotency-Key)", () => {
      const idempotencyKey = uuidv7();

      it("should process initial request with Idempotency-Key and return 201", async () => {
        const res = await request(app)
          .post("/api/v1/tasks")
          .set("Authorization", `Bearer ${memberToken}`)
          .set("X-Tenant-ID", tenantId)
          .set("Idempotency-Key", idempotencyKey)
          .send({
            projectId,
            title: "Idempotent Task Creation Test",
            priority: "LOW",
          });

        expect(res.status).toBe(201);
        expect(res.body.data.task.title).toBe("Idempotent Task Creation Test");
      });

      it("should replay cached response on duplicate submit with X-Cache-Lookup header without creating duplicate task", async () => {
        const res = await request(app)
          .post("/api/v1/tasks")
          .set("Authorization", `Bearer ${memberToken}`)
          .set("X-Tenant-ID", tenantId)
          .set("Idempotency-Key", idempotencyKey)
          .send({
            projectId,
            title: "Idempotent Task Creation Test",
            priority: "LOW",
          });

        expect(res.status).toBe(201);
        expect(res.headers["x-cache-lookup"]).toBe("HIT-IDEMPOTENT");
        expect(res.body.data.task.title).toBe("Idempotent Task Creation Test");
      });

      it("should replay cached response even when JSON keys are serialized in a different order", async () => {
        const res = await request(app)
          .post("/api/v1/tasks")
          .set("Authorization", `Bearer ${memberToken}`)
          .set("X-Tenant-ID", tenantId)
          .set("Idempotency-Key", idempotencyKey)
          .send({
            priority: "LOW",
            title: "Idempotent Task Creation Test",
            projectId,
          });

        expect(res.status).toBe(201);
        expect(res.headers["x-cache-lookup"]).toBe("HIT-IDEMPOTENT");
      });

      it("should return 422 Unprocessable Entity when reusing an Idempotency-Key with a different payload", async () => {
        const res = await request(app)
          .post("/api/v1/tasks")
          .set("Authorization", `Bearer ${memberToken}`)
          .set("X-Tenant-ID", tenantId)
          .set("Idempotency-Key", idempotencyKey)
          .send({
            projectId,
            title: "Completely Different Task Title",
            priority: "URGENT",
          });

        expect(res.status).toBe(422);
        expect(res.body.code).toBe("IDEMPOTENCY_KEY_PAYLOAD_MISMATCH");
      });

      it("should scope Idempotency-Key per user so another tenant member does not hit the first user's cache", async () => {
        const secondUserRes = await request(app)
          .post("/api/v1/auth/signup")
          .send({
            email: `idemp_member2_${Date.now()}@example.com`,
            password: "StrongPassword123!",
            fullName: "Second Member",
          });

        const secondMemberToken = secondUserRes.body.data.accessToken as string;
        const secondMemberId = secondUserRes.body.data.user.id as string;

        await pool.query(
          `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
          [tenantId, secondMemberId],
        );

        const res = await request(app)
          .post("/api/v1/tasks")
          .set("Authorization", `Bearer ${secondMemberToken}`)
          .set("X-Tenant-ID", tenantId)
          .set("Idempotency-Key", idempotencyKey)
          .send({
            projectId,
            title: "Idempotent Task Creation Test",
            priority: "LOW",
          });

        expect(res.status).toBe(201);
        expect(res.headers["x-cache-lookup"]).toBeUndefined();
      });
      it("should return 409 IDEMPOTENCY_IN_FLIGHT for concurrent identical requests instead of 422", async () => {
        const concurrentKey = uuidv7();
        const payload = {
          projectId,
          title: "Concurrent In-Flight Task",
          priority: "MEDIUM",
        };

        const [res1, res2] = await Promise.all([
          request(app)
            .post("/api/v1/tasks")
            .set("Authorization", `Bearer ${memberToken}`)
            .set("X-Tenant-ID", tenantId)
            .set("Idempotency-Key", concurrentKey)
            .send(payload),
          request(app)
            .post("/api/v1/tasks")
            .set("Authorization", `Bearer ${memberToken}`)
            .set("X-Tenant-ID", tenantId)
            .set("Idempotency-Key", concurrentKey)
            .send(payload),
        ]);

        const responses = [res1, res2].sort((a, b) => a.status - b.status);
        expect(responses[0]!.status).toBe(201);
        expect(responses[1]!.status).toBe(409);
        expect(responses[1]!.body.code).toBe("IDEMPOTENCY_IN_FLIGHT");
      });

      it("should NOT cache transient 401 or 429 responses so the client can retry with the same Idempotency-Key", async () => {
        for (const transientStatus of [401, 429] as const) {
          const transientKey = uuidv7();
          const transientUserId = uuidv7();
          let attempt = 0;

          const miniApp = express();
          miniApp.use(express.json());
          miniApp.use((req, _res, next) => {
            req.tenant = { id: tenantId, role: "MEMBER" };
            req.user = { id: transientUserId, email: "transient@example.com" };
            next();
          });
          miniApp.post("/test-transient", idempotency({ required: true }), (_req, res) => {
            attempt += 1;
            if (attempt === 1) {
              res.status(transientStatus).json({ status: transientStatus, code: "TRANSIENT_ERR" });
              return;
            }
            res.status(201).json({ ok: true, attempt });
          });

          const firstRes = await request(miniApp)
            .post("/test-transient")
            .set("Idempotency-Key", transientKey)
            .send({ item: "widget" });

          expect(firstRes.status).toBe(transientStatus);

          const retryRes = await request(miniApp)
            .post("/test-transient")
            .set("Idempotency-Key", transientKey)
            .send({ item: "widget" });

          expect(retryRes.status).toBe(201);
          expect(retryRes.headers["x-cache-lookup"]).toBeUndefined();
          expect(retryRes.body.attempt).toBe(2);
        }
      });
    });

    // ===========================================================================
    // 6. Concurrency, Unique Key & Assignee Integrity (Milestone 5.6 - Phase 0.5 & 0.7)
    // ===========================================================================
    describe("Concurrency Race & Unique Constraint Hardening", () => {
      it("should handle concurrent task creation without number collisions", async () => {
        // Fire 5 concurrent task creation requests simultaneously on the same project
        const concurrentRequests = Array.from({ length: 5 }, (_, i) =>
          request(app)
            .post("/api/v1/tasks")
            .set("Authorization", `Bearer ${memberToken}`)
            .set("X-Tenant-ID", tenantId)
            .send({
              projectId,
              title: `Concurrent Task ${i + 1}`,
              priority: "MEDIUM",
            }),
        );

        const responses = await Promise.all(concurrentRequests);

        // All 5 must succeed (201 Created)
        for (const res of responses) {
          expect(res.status).toBe(201);
        }

        const taskNumbers = responses.map((r) => r.body.data.task.number as number);
        // All 5 numbers must be completely unique without collision gaps
        expect(new Set(taskNumbers).size).toBe(5);
      });

      it("should return RFC 9457 409 Conflict instead of 500 when PostgreSQL unique constraint (23505) is violated", async () => {
        // Project with key 'TASK' already exists in this tenant (created in beforeAll).
        // Attempting to create another project with the same key violates UNIQUE(tenant_id, key).
        const conflictRes = await request(app)
          .post("/api/v1/projects")
          .set("Authorization", `Bearer ${memberToken}`)
          .set("X-Tenant-ID", tenantId)
          .send({
            name: "Duplicate Project Key",
            key: "TASK",
          });

        expect(conflictRes.status).toBe(409);
        expect(["PROJECT_KEY_ALREADY_EXISTS", "RESOURCE_CONFLICT"]).toContain(
          conflictRes.body.code,
        );
        expect(conflictRes.body.title).toBe("Conflict");
      });

      it("should reject assigning a task to a non-member on create and update (400 INVALID_ASSIGNEE)", async () => {
        const foreignUserId = uuidv7();

        const createRes = await request(app)
          .post("/api/v1/tasks")
          .set("Authorization", `Bearer ${memberToken}`)
          .set("X-Tenant-ID", tenantId)
          .send({
            projectId,
            title: "Foreign Assignee Create Attempt",
            assigneeId: foreignUserId,
          });

        expect(createRes.status).toBe(400);
        expect(createRes.body.code).toBe("INVALID_ASSIGNEE");

        const updateRes = await request(app)
          .patch(`/api/v1/tasks/${createdTaskId}`)
          .set("Authorization", `Bearer ${memberToken}`)
          .set("X-Tenant-ID", tenantId)
          .send({
            version: 2,
            assigneeId: foreignUserId,
          });

        expect(updateRes.status).toBe(400);
        expect(updateRes.body.code).toBe("INVALID_ASSIGNEE");
      });
      it("should return ETag on task reads/writes and 412 Precondition Failed on stale If-Match", async () => {
        const createRes = await request(app)
          .post("/api/v1/tasks")
          .set("Authorization", `Bearer ${memberToken}`)
          .set("X-Tenant-ID", tenantId)
          .send({
            projectId,
            title: "ETag Conditional Task",
            priority: "LOW",
          });

        expect(createRes.status).toBe(201);
        expect(createRes.headers.etag).toBe('"v1"');
        const taskId = createRes.body.data.task.id as string;

        const getRes = await request(app)
          .get(`/api/v1/tasks/${taskId}`)
          .set("Authorization", `Bearer ${memberToken}`)
          .set("X-Tenant-ID", tenantId);

        expect(getRes.status).toBe(200);
        expect(getRes.headers.etag).toBe('"v1"');

        // Valid If-Match succeeds and bumps ETag to "v2"
        const patchOk = await request(app)
          .patch(`/api/v1/tasks/${taskId}`)
          .set("Authorization", `Bearer ${memberToken}`)
          .set("X-Tenant-ID", tenantId)
          .set("If-Match", '"v1"')
          .send({ title: "Updated via If-Match" });

        expect(patchOk.status).toBe(200);
        expect(patchOk.headers.etag).toBe('"v2"');

        // Stale If-Match ("v1") must return 412 Precondition Failed
        const stalePatch = await request(app)
          .patch(`/api/v1/tasks/${taskId}`)
          .set("Authorization", `Bearer ${memberToken}`)
          .set("X-Tenant-ID", tenantId)
          .set("If-Match", '"v1"')
          .send({ title: "Stale Overwrite Attempt" });

        expect(stalePatch.status).toBe(412);
        expect(stalePatch.body.code).toBe("PRECONDITION_FAILED");
      });
    });
    // ===========================================================================
    // 7. Task Update & Delete Event Correctness (Phase 0.16)
    // ===========================================================================
    describe("Task Update Event Correctness (Phase 0.16)", () => {
      async function waitForAuditActions(
        resourceId: string,
        action: string,
        expectedCount: number,
      ): Promise<Array<{ actor_id: string | null }>> {
        for (let attempt = 0; attempt < 40; attempt++) {
          const rows = await withTenantTransaction(tenantId, async (client) => {
            const res = await client.query<{ actor_id: string | null }>(
              `SELECT actor_id
               FROM audit_logs
               WHERE tenant_id = $1 AND resource_type = 'task' AND resource_id = $2 AND action = $3
               ORDER BY created_at ASC`,
              [tenantId, resourceId, action],
            );
            return res.rows;
          });

          if (rows.length >= expectedCount) {
            return rows;
          }
          await new Promise((resolve) => setTimeout(resolve, 50));
        }

        throw new Error(`Timed out waiting for ${expectedCount} '${action}' audit log rows`);
      }

      it("should emit job.task_assigned only when assignee changes and attribute the real actor across outbox and audit logs", async () => {
        // Create two additional workspace members: Editor (actor) and Assignee
        const suffix = Date.now();
        const [editorSignup, assigneeSignup] = await Promise.all([
          request(app)
            .post("/api/v1/auth/signup")
            .send({
              email: `task_editor_${suffix}@example.com`,
              password: "StrongPassword123!",
              fullName: "Task Editor",
            }),
          request(app)
            .post("/api/v1/auth/signup")
            .send({
              email: `task_assignee_${suffix}@example.com`,
              password: "StrongPassword123!",
              fullName: "Task Assignee",
            }),
        ]);

        const editorToken = editorSignup.body.data.accessToken as string;
        const editorId = editorSignup.body.data.user.id as string;
        const assigneeId = assigneeSignup.body.data.user.id as string;

        await pool.query(
          `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'ADMIN'), ($1, $3, 'MEMBER')`,
          [tenantId, editorId, assigneeId],
        );

        // 1. Original creator (memberToken) creates an unassigned task
        const createRes = await request(app)
          .post("/api/v1/tasks")
          .set("Authorization", `Bearer ${memberToken}`)
          .set("X-Tenant-ID", tenantId)
          .send({
            projectId,
            title: "Event Correctness Task",
            priority: "MEDIUM",
          });

        expect(createRes.status).toBe(201);
        const taskId = createRes.body.data.task.id as string;
        const creatorId = createRes.body.data.task.createdBy as string;
        expect(creatorId).not.toBe(editorId);

        // 2. Editor assigns the task (null -> assigneeId): MUST fire job.task_assigned with editorId
        const assignRes = await request(app)
          .patch(`/api/v1/tasks/${taskId}`)
          .set("Authorization", `Bearer ${editorToken}`)
          .set("X-Tenant-ID", tenantId)
          .send({
            version: 1,
            assigneeId,
          });

        expect(assignRes.status).toBe(200);
        expect(assignRes.body.data.task.version).toBe(2);

        // 3. Editor updates title while re-sending the SAME assigneeId: must NOT emit a duplicate email
        const sameAssigneePatchRes = await request(app)
          .patch(`/api/v1/tasks/${taskId}`)
          .set("Authorization", `Bearer ${editorToken}`)
          .set("X-Tenant-ID", tenantId)
          .send({
            version: 2,
            title: "Event Correctness Task Renamed",
            assigneeId,
          });

        expect(sameAssigneePatchRes.status).toBe(200);
        expect(sameAssigneePatchRes.body.data.task.version).toBe(3);

        const assignEventsAfterNoOp = await pool.query<{ payload: Record<string, unknown> }>(
          `SELECT payload
           FROM outbox_events
           WHERE tenant_id = $1
             AND event_type = 'job.task_assigned'
             AND payload->>'taskId' = $2
           ORDER BY created_at ASC`,
          [tenantId, taskId],
        );

        expect(assignEventsAfterNoOp.rows).toHaveLength(1);
        expect(assignEventsAfterNoOp.rows[0]?.payload.actorId).toBe(editorId);
        expect(assignEventsAfterNoOp.rows[0]?.payload.actorId).not.toBe(creatorId);
        expect(assignEventsAfterNoOp.rows[0]?.payload.assignerName).toBe("Task Editor");
        expect(assignEventsAfterNoOp.rows[0]?.payload.assigneeId).toBe(assigneeId);

        const updateWebhooks = await pool.query<{ payload: Record<string, unknown> }>(
          `SELECT payload
           FROM outbox_events
           WHERE tenant_id = $1
             AND event_type = 'webhook.fanout'
             AND payload->>'event' = 'task.updated'
             AND payload->'data'->>'id' = $2
           ORDER BY created_at ASC`,
          [tenantId, taskId],
        );

        expect(updateWebhooks.rows).toHaveLength(2);
        for (const row of updateWebhooks.rows) {
          expect(row.payload.actorId).toBe(editorId);
        }

        const updateAudits = await waitForAuditActions(taskId, "task.updated", 2);
        for (const row of updateAudits) {
          expect(row.actor_id).toBe(editorId);
        }

        // 4. Editor reassigns task to creatorId (assigneeId -> creatorId): MUST emit a 2nd assignment event
        const reassignRes = await request(app)
          .patch(`/api/v1/tasks/${taskId}`)
          .set("Authorization", `Bearer ${editorToken}`)
          .set("X-Tenant-ID", tenantId)
          .send({
            version: 3,
            assigneeId: creatorId,
          });

        expect(reassignRes.status).toBe(200);

        const assignEventsAfterReassign = await pool.query<{ payload: Record<string, unknown> }>(
          `SELECT payload
           FROM outbox_events
           WHERE tenant_id = $1
             AND event_type = 'job.task_assigned'
             AND payload->>'taskId' = $2
           ORDER BY created_at ASC`,
          [tenantId, taskId],
        );

        expect(assignEventsAfterReassign.rows).toHaveLength(2);
        expect(assignEventsAfterReassign.rows[1]?.payload.assigneeId).toBe(creatorId);
        expect(assignEventsAfterReassign.rows[1]?.payload.actorId).toBe(editorId);

        // 5. Editor deletes task: task.deleted webhook + audit log must carry editorId
        const deleteRes = await request(app)
          .delete(`/api/v1/tasks/${taskId}`)
          .set("Authorization", `Bearer ${editorToken}`)
          .set("X-Tenant-ID", tenantId);

        expect(deleteRes.status).toBe(204);

        const deleteWebhooks = await pool.query<{ payload: Record<string, unknown> }>(
          `SELECT payload
           FROM outbox_events
           WHERE tenant_id = $1
             AND event_type = 'webhook.fanout'
             AND payload->>'event' = 'task.deleted'
             AND payload->'data'->>'id' = $2`,
          [tenantId, taskId],
        );

        expect(deleteWebhooks.rows).toHaveLength(1);
        expect(deleteWebhooks.rows[0]?.payload.actorId).toBe(editorId);

        const deleteAudits = await waitForAuditActions(taskId, "task.deleted", 1);
        expect(deleteAudits[0]?.actor_id).toBe(editorId);
      });
    });
  },
);
