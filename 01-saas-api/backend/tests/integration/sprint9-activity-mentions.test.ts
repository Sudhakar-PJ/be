import request from "supertest";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { pool } from "../../src/config/database";
import { redis } from "../../src/config/redis";

describe(
  "Sprint 9: Activity Streams, Field Diffs & Tenant-Safe @Mentions",
  { timeout: 30000 },
  () => {
    const password = "StrongPassword123!";
    const tenantId = uuidv7();
    const stamp = Date.now();
    const adminHandle = `s9admin_${stamp}`;
    const memberHandle = `s9member_${stamp}`;
    const outsiderHandle = `s9outsider_${stamp}`;

    const adminEmail = `${adminHandle}@example.com`;
    const memberEmail = `${memberHandle}@example.com`;
    const outsiderEmail = `${outsiderHandle}@example.com`;

    let adminId: string;
    let adminToken: string;
    let memberId: string;
    let outsiderId: string;
    let projectId: string;
    let taskId: string;
    let taskVersion: number;

    beforeAll(async () => {
      await pool.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'Activity Corp', $2)`, [
        tenantId,
        `activity-corp-${stamp}`,
      ]);

      const [r1, r2, r3] = await Promise.all([
        request(app).post("/api/v1/auth/signup").send({
          email: adminEmail,
          password,
          fullName: "Sprint9 Admin",
        }),
        request(app).post("/api/v1/auth/signup").send({
          email: memberEmail,
          password,
          fullName: "Sprint9 Member",
        }),
        request(app).post("/api/v1/auth/signup").send({
          email: outsiderEmail,
          password,
          fullName: "Sprint9 Outsider",
        }),
      ]);

      adminId = r1.body.data.user.id as string;
      adminToken = r1.body.data.accessToken as string;
      memberId = r2.body.data.user.id as string;
      outsiderId = r3.body.data.user.id as string;

      // Only admin & member belong to tenantId; outsider does NOT
      await pool.query(
        `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'ADMIN'), ($1, $3, 'MEMBER')`,
        [tenantId, adminId, memberId],
      );

      const projRes = await request(app)
        .post("/api/v1/projects")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({ name: "Activity Project", key: "ACTV" });
      projectId = projRes.body.data.project.id as string;
    });

    beforeEach(async () => {
      const rlKeys = await redis.keys("rl:auth:*");
      if (rlKeys.length > 0) await redis.del(...rlKeys);
    });

    afterAll(async () => {
      await pool.query("DELETE FROM tenants WHERE id = $1", [tenantId]);
      await pool.query("DELETE FROM users WHERE id IN ($1, $2, $3)", [
        adminId,
        memberId,
        outsiderId,
      ]);
    });

    it("1. Records TASK_CREATED and resolves only in-tenant @mentions (ignoring self & outsiders)", async () => {
      const createRes = await request(app)
        .post("/api/v1/tasks")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({
          projectId,
          title: "Audit Auth Flow",
          description: `Hey @${memberHandle}, @${adminHandle} (self), and @${outsiderEmail} (outsider), please check contact@acme.com.`,
        });

      expect(createRes.status).toBe(201);
      taskId = createRes.body.data.task.id as string;
      taskVersion = createRes.body.data.task.version as number;

      const actRes = await request(app)
        .get(`/api/v1/tasks/${taskId}/activity`)
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId);

      expect(actRes.status).toBe(200);
      const actions = actRes.body.data.items.map((a: { action: string }) => a.action);
      expect(actions).toContain("TASK_CREATED");
      expect(actions).toContain("USER_MENTIONED");

      const mentionItems = actRes.body.data.items.filter(
        (a: { action: string }) => a.action === "USER_MENTIONED",
      );
      expect(mentionItems).toHaveLength(1);
      expect(mentionItems[0].metadata.mentionedUserId).toBe(memberId);

      // Verify outbox event queued for task.mentioned
      const outboxRes = await pool.query(
        `SELECT payload FROM outbox_events
       WHERE tenant_id = $1 AND event_type = 'webhook.fanout' AND payload->>'event' = 'task.mentioned'`,
        [tenantId],
      );
      expect(outboxRes.rows).toHaveLength(1);
      expect(outboxRes.rows[0]?.payload.data.mentionedUsers).toEqual([
        { id: memberId, email: memberEmail },
      ]);
    });

    it("2. Captures atomic field-level diffs on PATCH and supports keyset pagination on GET /activity", async () => {
      const patchRes = await request(app)
        .patch(`/api/v1/tasks/${taskId}`)
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({
          version: taskVersion,
          title: "Audit Auth Flow v2",
          status: "IN_PROGRESS",
          priority: "URGENT",
          assigneeId: memberId,
        });

      expect(patchRes.status).toBe(200);

      // Page 1 (limit=2)
      const page1 = await request(app)
        .get(`/api/v1/tasks/${taskId}/activity?limit=2`)
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId);

      expect(page1.status).toBe(200);
      expect(page1.body.data.items).toHaveLength(2);
      expect(page1.body.data.pageInfo.hasNextPage).toBe(true);

      // Collect all pages
      const allItems = [...page1.body.data.items];
      let hasNextPage = page1.body.data.pageInfo.hasNextPage as boolean;
      let endCursor = page1.body.data.pageInfo.endCursor as string | null;
      while (hasNextPage && endCursor) {
        const nextPage = await request(app)
          .get(`/api/v1/tasks/${taskId}/activity?limit=2&cursor=${encodeURIComponent(endCursor)}`)
          .set("Authorization", `Bearer ${adminToken}`)
          .set("X-Tenant-ID", tenantId);
        expect(nextPage.status).toBe(200);
        allItems.push(...nextPage.body.data.items);
        hasNextPage = nextPage.body.data.pageInfo.hasNextPage as boolean;
        endCursor = nextPage.body.data.pageInfo.endCursor as string | null;
      }

      const statusDiff = allItems.find((a: { action: string }) => a.action === "STATUS_CHANGED");
      expect(statusDiff).toMatchObject({
        fieldName: "status",
        oldValue: "TODO",
        newValue: "IN_PROGRESS",
        actorId: adminId,
      });

      const priorityDiff = allItems.find(
        (a: { action: string }) => a.action === "PRIORITY_CHANGED",
      );
      expect(priorityDiff).toMatchObject({
        fieldName: "priority",
        oldValue: "MEDIUM",
        newValue: "URGENT",
      });

      const assigneeDiff = allItems.find(
        (a: { action: string }) => a.action === "ASSIGNEE_UPDATED",
      );
      expect(assigneeDiff).toMatchObject({
        fieldName: "assigneeId",
        oldValue: null,
        newValue: memberId,
      });
    });
  },
);
