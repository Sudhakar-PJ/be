import request from "supertest";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { pool } from "../../src/config/database";
import { redis } from "../../src/config/redis";

describe(
  "Sprint 5: Issue Hierarchy, Recursive Rollups & Multi-Dimensional Filtering",
  { timeout: 30000 },
  () => {
    const password = "StrongPassword123!";
    const tenantId = uuidv7();
    const adminEmail = `s5_admin_${Date.now()}@example.com`;
    const memberEmail = `s5_member_${Date.now()}@example.com`;

    let adminId: string;
    let adminToken: string;
    let memberId: string;
    let memberToken: string;

    let projectAId: string;
    let projectBId: string;

    let epicId: string;
    let task1Id: string;
    let task1Version: number;
    let task2Id: string;
    let sub1Id: string;
    let sub2Id: string;
    let sub2Version: number;

    beforeAll(async () => {
      await pool.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'Hierarchy Corp', $2)`, [
        tenantId,
        `hierarchy-corp-${Date.now()}`,
      ]);

      const [r1, r2] = await Promise.all([
        request(app).post("/api/v1/auth/signup").send({
          email: adminEmail,
          password,
          fullName: "Sprint5 Admin",
        }),
        request(app).post("/api/v1/auth/signup").send({
          email: memberEmail,
          password,
          fullName: "Sprint5 Member",
        }),
      ]);

      adminId = r1.body.data.user.id as string;
      adminToken = r1.body.data.accessToken as string;
      memberId = r2.body.data.user.id as string;
      memberToken = r2.body.data.accessToken as string;

      await pool.query(
        `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'ADMIN'), ($1, $3, 'MEMBER')`,
        [tenantId, adminId, memberId],
      );

      const [pA, pB] = await Promise.all([
        request(app)
          .post("/api/v1/projects")
          .set("Authorization", `Bearer ${adminToken}`)
          .set("X-Tenant-ID", tenantId)
          .send({ name: "Project Alpha", key: "ALPH" }),
        request(app)
          .post("/api/v1/projects")
          .set("Authorization", `Bearer ${adminToken}`)
          .set("X-Tenant-ID", tenantId)
          .send({ name: "Project Beta", key: "BETA" }),
      ]);

      projectAId = pA.body.data.project.id as string;
      projectBId = pB.body.data.project.id as string;
    });

    beforeEach(async () => {
      const rlKeys = await redis.keys("rl:auth:*");
      if (rlKeys.length > 0) await redis.del(...rlKeys);
    });

    afterAll(async () => {
      await pool.query("DELETE FROM tenants WHERE id = $1", [tenantId]);
      await pool.query("DELETE FROM users WHERE id IN ($1, $2)", [adminId, memberId]);
    });

    it("1. Rejects invalid issueType/parentTaskId combinations at validation boundary", async () => {
      const fakeParentId = uuidv7();

      const epicWithParent = await request(app)
        .post("/api/v1/tasks")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({
          projectId: projectAId,
          title: "Invalid Epic",
          issueType: "EPIC",
          parentTaskId: fakeParentId,
        });
      expect(epicWithParent.status).toBe(422);

      const orphanSubtask = await request(app)
        .post("/api/v1/tasks")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({
          projectId: projectAId,
          title: "Orphan Subtask",
          issueType: "SUBTASK",
        });
      expect(orphanSubtask.status).toBe(422);
    });

    it("2. Builds a 3-level hierarchy (Epic -> Task -> Subtask) and blocks cross-project or leaf parenting", async () => {
      const epicRes = await request(app)
        .post("/api/v1/tasks")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({
          projectId: projectAId,
          title: "Q4 Auth Overhaul",
          issueType: "EPIC",
          priority: "URGENT",
          assigneeId: memberId,
          startDate: "2026-12-01T00:00:00Z",
          dueDate: "2026-12-20T00:00:00Z",
          estimatedHours: 40,
        });
      expect(epicRes.status).toBe(201);
      epicId = epicRes.body.data.task.id as string;
      expect(epicRes.body.data.task.issueType).toBe("EPIC");
      expect(epicRes.body.data.task.estimatedHours).toBe(40);
      expect(epicRes.body.data.task.loggedHours).toBe(0);

      // Cross-project parent rejected
      const crossProject = await request(app)
        .post("/api/v1/tasks")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({
          projectId: projectBId,
          title: "Wrong Project Child",
          issueType: "TASK",
          parentTaskId: epicId,
        });
      expect(crossProject.status).toBe(400);
      expect(crossProject.body.code).toBe("CROSS_PROJECT_PARENT_MISMATCH");

      // Two child tasks under Epic
      const t1Res = await request(app)
        .post("/api/v1/tasks")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({
          projectId: projectAId,
          title: "Implement PKCE",
          issueType: "TASK",
          parentTaskId: epicId,
          dueDate: "2026-12-10T00:00:00Z",
        });
      expect(t1Res.status).toBe(201);
      task1Id = t1Res.body.data.task.id as string;
      task1Version = t1Res.body.data.task.version as number;

      const t2Res = await request(app)
        .post("/api/v1/tasks")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({
          projectId: projectAId,
          title: "Fix Token Refresh Bug",
          issueType: "BUG",
          parentTaskId: epicId,
          assigneeId: adminId,
        });
      expect(t2Res.status).toBe(201);
      task2Id = t2Res.body.data.task.id as string;

      // Two subtasks under Task 1
      const s1Res = await request(app)
        .post("/api/v1/tasks")
        .set("Authorization", `Bearer ${memberToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({
          projectId: projectAId,
          title: "Write PKCE verifier",
          issueType: "SUBTASK",
          parentTaskId: task1Id,
          status: "DONE",
        });
      expect(s1Res.status).toBe(201);
      sub1Id = s1Res.body.data.task.id as string;

      const s2Res = await request(app)
        .post("/api/v1/tasks")
        .set("Authorization", `Bearer ${memberToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({
          projectId: projectAId,
          title: "Add PKCE tests",
          issueType: "SUBTASK",
          parentTaskId: task1Id,
          status: "IN_PROGRESS",
        });
      expect(s2Res.status).toBe(201);
      sub2Id = s2Res.body.data.task.id as string;
      sub2Version = s2Res.body.data.task.version as number;

      // Cannot nest under a SUBTASK
      const underSubtask = await request(app)
        .post("/api/v1/tasks")
        .set("Authorization", `Bearer ${memberToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({
          projectId: projectAId,
          title: "Grandchild under Subtask",
          issueType: "SUBTASK",
          parentTaskId: sub1Id,
        });
      expect(underSubtask.status).toBe(400);
      expect(underSubtask.body.code).toBe("INVALID_PARENT_ISSUE_TYPE");
    });

    it("3. Computes recursive descendant rollup on GET /api/v1/tasks/:id/subtasks", async () => {
      const res = await request(app)
        .get(`/api/v1/tasks/${epicId}/subtasks`)
        .set("Authorization", `Bearer ${memberToken}`)
        .set("X-Tenant-ID", tenantId);

      expect(res.status).toBe(200);
      // Direct children of Epic: task1 and task2
      expect(res.body.data.items).toHaveLength(2);
      // Recursive rollup across task1, task2, sub1 (DONE), sub2 (IN_PROGRESS)
      expect(res.body.data.progress).toEqual({
        total: 4,
        done: 1,
        canceled: 0,
        percentComplete: 25,
      });
    });

    it("4. Blocks closing parent task while child subtasks are open, then allows once closed", async () => {
      const blocked = await request(app)
        .patch(`/api/v1/tasks/${task1Id}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({ version: task1Version, status: "DONE" });

      expect(blocked.status).toBe(409);
      expect(blocked.body.code).toBe("OPEN_SUBTASKS_EXIST");

      // Close sub2 first
      const closeSub2 = await request(app)
        .patch(`/api/v1/tasks/${sub2Id}`)
        .set("Authorization", `Bearer ${memberToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({ version: sub2Version, status: "DONE" });
      expect(closeSub2.status).toBe(200);

      // Now task1 can be marked DONE
      const closeTask1 = await request(app)
        .patch(`/api/v1/tasks/${task1Id}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({ version: task1Version, status: "DONE" });
      expect(closeTask1.status).toBe(200);
      task1Version = closeTask1.body.data.task.version as number;
    });

    it("5. Prevents circular reparenting via recursive ancestor check", async () => {
      const parentRes = await request(app)
        .post("/api/v1/tasks")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({
          projectId: projectAId,
          title: "Cycle Parent Task",
          issueType: "TASK",
        });
      expect(parentRes.status).toBe(201);
      const cycleParentId = parentRes.body.data.task.id as string;
      const cycleParentVersion = parentRes.body.data.task.version as number;

      const childRes = await request(app)
        .post("/api/v1/tasks")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({
          projectId: projectAId,
          title: "Cycle Child Task",
          issueType: "TASK",
          parentTaskId: cycleParentId,
        });
      expect(childRes.status).toBe(201);
      const cycleChildId = childRes.body.data.task.id as string;

      // Attempt to reparent cycleParentId under its own descendant cycleChildId
      const cycleRes = await request(app)
        .patch(`/api/v1/tasks/${cycleParentId}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({ version: cycleParentVersion, parentTaskId: cycleChildId });

      expect(cycleRes.status).toBe(409);
      expect(cycleRes.body.code).toBe("CIRCULAR_HIERARCHY_DETECTED");
    });

    it("6. Supports multi-dimensional filtering (assignee=me, unassigned, issueType, reporter, dueBefore/After)", async () => {
      const meRes = await request(app)
        .get("/api/v1/tasks?assignee=me")
        .set("Authorization", `Bearer ${memberToken}`)
        .set("X-Tenant-ID", tenantId);
      expect(meRes.status).toBe(200);
      expect(meRes.body.data.items.map((t: { id: string }) => t.id)).toContain(epicId);
      expect(meRes.body.data.items.map((t: { id: string }) => t.id)).not.toContain(task2Id);

      const unassignedRes = await request(app)
        .get("/api/v1/tasks?assignee=unassigned")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId);
      expect(unassignedRes.status).toBe(200);
      expect(unassignedRes.body.data.items.map((t: { id: string }) => t.id)).toContain(task1Id);

      const epicOnlyRes = await request(app)
        .get(
          `/api/v1/tasks?issueType=EPIC&reporter=${adminId}&dueBefore=2026-12-25T00:00:00Z&dueAfter=2026-12-15T00:00:00Z`,
        )
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId);
      expect(epicOnlyRes.status).toBe(200);
      expect(epicOnlyRes.body.data.items).toHaveLength(1);
      expect(epicOnlyRes.body.data.items[0].id).toBe(epicId);
    });

    it("7. Cascade-deletes all descendants when parent Epic is deleted", async () => {
      const delRes = await request(app)
        .delete(`/api/v1/tasks/${epicId}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId);
      expect(delRes.status).toBe(204);

      const subCheck = await request(app)
        .get(`/api/v1/tasks/${sub1Id}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId);
      expect(subCheck.status).toBe(404);
    });
  },
);
