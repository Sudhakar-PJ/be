import request from "supertest";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { pool } from "../../src/config/database";
import { redis } from "../../src/config/redis";

describe("Sprint 6: DAG Blocker Cycle Detection & JSONB Custom Fields", { timeout: 30000 }, () => {
  const password = "StrongPassword123!";
  const tenantId = uuidv7();
  const adminEmail = `s6_admin_${Date.now()}@example.com`;
  const memberEmail = `s6_member_${Date.now()}@example.com`;

  let adminId: string;
  let adminToken: string;
  let memberId: string;
  let memberToken: string;
  let projectId: string;

  let taskAId: string;
  let taskBId: string;
  let taskCId: string;
  let relationBCId: string;

  beforeAll(async () => {
    await pool.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'DagFields Corp', $2)`, [
      tenantId,
      `dagfields-corp-${Date.now()}`,
    ]);

    const [r1, r2] = await Promise.all([
      request(app).post("/api/v1/auth/signup").send({
        email: adminEmail,
        password,
        fullName: "Sprint6 Admin",
      }),
      request(app).post("/api/v1/auth/signup").send({
        email: memberEmail,
        password,
        fullName: "Sprint6 Member",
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

    const projRes = await request(app)
      .post("/api/v1/projects")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("X-Tenant-ID", tenantId)
      .send({ name: "DAG & Fields", key: "DAGF" });
    projectId = projRes.body.data.project.id as string;

    const [tA, tB, tC] = await Promise.all([
      request(app)
        .post("/api/v1/tasks")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({ projectId, title: "Task A" }),
      request(app)
        .post("/api/v1/tasks")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({ projectId, title: "Task B" }),
      request(app)
        .post("/api/v1/tasks")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({ projectId, title: "Task C" }),
    ]);

    taskAId = tA.body.data.task.id as string;
    taskBId = tB.body.data.task.id as string;
    taskCId = tC.body.data.task.id as string;
  });

  beforeEach(async () => {
    const rlKeys = await redis.keys("rl:auth:*");
    if (rlKeys.length > 0) await redis.del(...rlKeys);
  });

  afterAll(async () => {
    await pool.query("DELETE FROM tenants WHERE id = $1", [tenantId]);
    await pool.query("DELETE FROM users WHERE id IN ($1, $2)", [adminId, memberId]);
  });

  it("1. Rejects self-links and multi-hop circular blocker dependencies (BLOCKS & BLOCKED_BY)", async () => {
    const selfRes = await request(app)
      .post(`/api/v1/tasks/${taskAId}/relations`)
      .set("Authorization", `Bearer ${memberToken}`)
      .set("X-Tenant-ID", tenantId)
      .send({ targetTaskId: taskAId, relationType: "BLOCKS" });
    expect(selfRes.status).toBe(400);
    expect(selfRes.body.code).toBe("CIRCULAR_DEPENDENCY_DETECTED");

    // A -> B
    const abRes = await request(app)
      .post(`/api/v1/tasks/${taskAId}/relations`)
      .set("Authorization", `Bearer ${memberToken}`)
      .set("X-Tenant-ID", tenantId)
      .send({ targetTaskId: taskBId, relationType: "BLOCKS" });
    expect(abRes.status).toBe(201);

    // B -> C
    const bcRes = await request(app)
      .post(`/api/v1/tasks/${taskBId}/relations`)
      .set("Authorization", `Bearer ${memberToken}`)
      .set("X-Tenant-ID", tenantId)
      .send({ targetTaskId: taskCId, relationType: "BLOCKS" });
    expect(bcRes.status).toBe(201);
    relationBCId = bcRes.body.data.relation.id as string;

    // C -> A closes cycle A -> B -> C -> A
    const caRes = await request(app)
      .post(`/api/v1/tasks/${taskCId}/relations`)
      .set("Authorization", `Bearer ${memberToken}`)
      .set("X-Tenant-ID", tenantId)
      .send({ targetTaskId: taskAId, relationType: "BLOCKS" });
    expect(caRes.status).toBe(400);
    expect(caRes.body.code).toBe("CIRCULAR_DEPENDENCY_DETECTED");

    // A BLOCKED_BY C is semantically identical to C BLOCKS A -> also blocked!
    const aBlockedByC = await request(app)
      .post(`/api/v1/tasks/${taskAId}/relations`)
      .set("Authorization", `Bearer ${memberToken}`)
      .set("X-Tenant-ID", tenantId)
      .send({ targetTaskId: taskCId, relationType: "BLOCKED_BY" });
    expect(aBlockedByC.status).toBe(400);
    expect(aBlockedByC.body.code).toBe("CIRCULAR_DEPENDENCY_DETECTED");

    // Non-blocking RELATES_TO is allowed even between C and A
    const relatesRes = await request(app)
      .post(`/api/v1/tasks/${taskCId}/relations`)
      .set("Authorization", `Bearer ${memberToken}`)
      .set("X-Tenant-ID", tenantId)
      .send({ targetTaskId: taskAId, relationType: "RELATES_TO" });
    expect(relatesRes.status).toBe(201);
  });

  it("2. Allows breaking a blocker cycle by deleting an edge, then adding the new direction", async () => {
    const delRes = await request(app)
      .delete(`/api/v1/tasks/${taskBId}/relations/${relationBCId}`)
      .set("Authorization", `Bearer ${memberToken}`)
      .set("X-Tenant-ID", tenantId);
    expect(delRes.status).toBe(204);

    // Now C -> A -> B is acyclic and succeeds
    const caRes = await request(app)
      .post(`/api/v1/tasks/${taskCId}/relations`)
      .set("Authorization", `Bearer ${memberToken}`)
      .set("X-Tenant-ID", tenantId)
      .send({ targetTaskId: taskAId, relationType: "BLOCKS" });
    expect(caRes.status).toBe(201);

    const listRes = await request(app)
      .get(`/api/v1/tasks/${taskAId}/relations`)
      .set("Authorization", `Bearer ${memberToken}`)
      .set("X-Tenant-ID", tenantId);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.relations.length).toBeGreaterThanOrEqual(2);
  });

  it("3. Enforces dynamic custom field definitions, required fields, types, and GIN JSONB filtering", async () => {
    // Define tenant-wide required DROPDOWN + project-scoped NUMBER and MULTI_SELECT
    const f1 = await request(app)
      .post("/api/v1/custom-fields")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("X-Tenant-ID", tenantId)
      .send({
        name: "Customer Tier",
        fieldKey: "customer_tier",
        fieldType: "DROPDOWN",
        options: ["enterprise", "pro", "free"],
        isRequired: true,
      });
    expect(f1.status).toBe(201);

    const f2 = await request(app)
      .post("/api/v1/custom-fields")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("X-Tenant-ID", tenantId)
      .send({
        projectId,
        name: "Story Points Est",
        fieldKey: "story_points_est",
        fieldType: "NUMBER",
      });
    expect(f2.status).toBe(201);

    const f3 = await request(app)
      .post("/api/v1/custom-fields")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("X-Tenant-ID", tenantId)
      .send({
        projectId,
        name: "Affected Regions",
        fieldKey: "affected_regions",
        fieldType: "MULTI_SELECT",
        options: ["us", "eu", "apac"],
      });
    expect(f3.status).toBe(201);

    // Missing required custom field
    const missingReq = await request(app)
      .post("/api/v1/tasks")
      .set("Authorization", `Bearer ${memberToken}`)
      .set("X-Tenant-ID", tenantId)
      .send({ projectId, title: "Missing Tier" });
    expect(missingReq.status).toBe(400);
    expect(missingReq.body.code).toBe("INVALID_CUSTOM_FIELD_VALUE");

    // Unknown custom field
    const unknownKey = await request(app)
      .post("/api/v1/tasks")
      .set("Authorization", `Bearer ${memberToken}`)
      .set("X-Tenant-ID", tenantId)
      .send({
        projectId,
        title: "Unknown Field",
        customFieldValues: { customer_tier: "pro", rogue_key: 123 },
      });
    expect(unknownKey.status).toBe(400);
    expect(unknownKey.body.code).toBe("UNKNOWN_CUSTOM_FIELD");

    // Invalid value type (string instead of number)
    const badType = await request(app)
      .post("/api/v1/tasks")
      .set("Authorization", `Bearer ${memberToken}`)
      .set("X-Tenant-ID", tenantId)
      .send({
        projectId,
        title: "Bad Number",
        customFieldValues: { customer_tier: "pro", story_points_est: "five" },
      });
    expect(badType.status).toBe(400);
    expect(badType.body.code).toBe("INVALID_CUSTOM_FIELD_VALUE");

    // Valid creation + partial PATCH merge
    const valid1 = await request(app)
      .post("/api/v1/tasks")
      .set("Authorization", `Bearer ${memberToken}`)
      .set("X-Tenant-ID", tenantId)
      .send({
        projectId,
        title: "Enterprise EU Deal",
        customFieldValues: {
          customer_tier: "enterprise",
          story_points_est: 8,
          affected_regions: ["eu", "us"],
        },
      });
    expect(valid1.status).toBe(201);
    const dealTaskId = valid1.body.data.task.id as string;
    const dealVersion = valid1.body.data.task.version as number;

    const valid2 = await request(app)
      .post("/api/v1/tasks")
      .set("Authorization", `Bearer ${memberToken}`)
      .set("X-Tenant-ID", tenantId)
      .send({
        projectId,
        title: "Pro APAC Deal",
        customFieldValues: {
          customer_tier: "pro",
          affected_regions: ["apac"],
        },
      });
    expect(valid2.status).toBe(201);

    // Partial PATCH merges JSONB without wiping existing keys
    const patchRes = await request(app)
      .patch(`/api/v1/tasks/${dealTaskId}`)
      .set("Authorization", `Bearer ${memberToken}`)
      .set("X-Tenant-ID", tenantId)
      .send({
        version: dealVersion,
        customFieldValues: { story_points_est: 13 },
      });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.task.customFieldValues).toEqual({
      customer_tier: "enterprise",
      story_points_est: 13,
      affected_regions: ["eu", "us"],
    });

    // GIN JSONB @> filtering
    const filterTier = await request(app)
      .get(
        `/api/v1/tasks?customField=${encodeURIComponent(JSON.stringify({ customer_tier: "enterprise" }))}`,
      )
      .set("Authorization", `Bearer ${memberToken}`)
      .set("X-Tenant-ID", tenantId);
    expect(filterTier.status).toBe(200);
    expect(filterTier.body.data.items).toHaveLength(1);
    expect(filterTier.body.data.items[0].id).toBe(dealTaskId);

    const filterRegion = await request(app)
      .get(
        `/api/v1/tasks?customField=${encodeURIComponent(JSON.stringify({ affected_regions: ["eu"] }))}`,
      )
      .set("Authorization", `Bearer ${memberToken}`)
      .set("X-Tenant-ID", tenantId);
    expect(filterRegion.status).toBe(200);
    expect(filterRegion.body.data.items).toHaveLength(1);
    expect(filterRegion.body.data.items[0].id).toBe(dealTaskId);
  });
  it("4. Refuses a custom field key already used in the other scope (or the same one)", async () => {
    const create = (body: Record<string, unknown>) =>
      request(app)
        .post("/api/v1/custom-fields")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({ fieldType: "TEXT", ...body });

    // Workspace-wide `customer_tier` exists (test 3): a project field can't take it.
    const projectClash = await create({ projectId, name: "Tier", fieldKey: "customer_tier" });
    expect(projectClash.status).toBe(409);
    expect(projectClash.body.code).toBe("CUSTOM_FIELD_KEY_TAKEN");

    // Project-scoped `story_points_est` exists (test 3): it can't become workspace-wide.
    const workspaceClash = await create({ name: "Points", fieldKey: "story_points_est" });
    expect(workspaceClash.status).toBe(409);
    expect(workspaceClash.body.code).toBe("CUSTOM_FIELD_KEY_TAKEN");

    // Same scope, same key: the same specific code, not a generic conflict.
    const sameScope = await create({ projectId, name: "Regions", fieldKey: "affected_regions" });
    expect(sameScope.status).toBe(409);
    expect(sameScope.body.code).toBe("CUSTOM_FIELD_KEY_TAKEN");

    // A fresh key is fine in either scope.
    expect((await create({ projectId, name: "Owner team", fieldKey: "owner_team" })).status).toBe(
      201,
    );
    expect((await create({ name: "Cost centre", fieldKey: "cost_centre" })).status).toBe(201);

    // Two creates of the same new key in different scopes at the same moment: one wins.
    const [a, b] = await Promise.all([
      create({ name: "Region", fieldKey: "race_key" }),
      create({ projectId, name: "Region", fieldKey: "race_key" }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
  });
});
