import request from "supertest";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { pool } from "../../src/config/database";
import { redis } from "../../src/config/redis";

describe("Sprint 4: Two-Tier Authorization & Project-Level RLS", { timeout: 30000 }, () => {
  const password = "StrongPassword123!";
  const tenantId = uuidv7();
  const adminEmail = `s4_admin_${Date.now()}@example.com`;
  const memberEmail = `s4_member_${Date.now()}@example.com`;

  let adminId: string;
  let adminToken: string;
  let memberId: string;
  let memberToken: string;

  let alphaProjectId: string;
  let betaProjectId: string;
  let betaTaskId: string;

  beforeAll(async () => {
    await pool.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'TwoTier Corp', $2)`, [
      tenantId,
      `twotier-corp-${Date.now()}`,
    ]);

    const [r1, r2] = await Promise.all([
      request(app).post("/api/v1/auth/signup").send({
        email: adminEmail,
        password,
        fullName: "Admin User",
      }),
      request(app).post("/api/v1/auth/signup").send({
        email: memberEmail,
        password,
        fullName: "Member User",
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
  });

  beforeEach(async () => {
    const rlKeys = await redis.keys("rl:auth:*");
    if (rlKeys.length > 0) await redis.del(...rlKeys);
  });

  afterAll(async () => {
    await pool.query("DELETE FROM tenants WHERE id = $1", [tenantId]);
    await pool.query("DELETE FROM users WHERE id IN ($1, $2)", [adminId, memberId]);
  });

  it("compartments PRIVATE projects & tasks via PostgreSQL RLS for MEMBERs while ADMIN sees all", async () => {
    // 1. Admin creates two PRIVATE projects: Alpha & Beta
    const alphaRes = await request(app)
      .post("/api/v1/projects")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("X-Tenant-ID", tenantId)
      .send({ name: "Project Alpha", key: "ALP", visibility: "PRIVATE" });
    expect(alphaRes.status).toBe(201);
    alphaProjectId = alphaRes.body.data.project.id as string;

    const betaRes = await request(app)
      .post("/api/v1/projects")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("X-Tenant-ID", tenantId)
      .send({ name: "Project Beta", key: "BET", visibility: "PRIVATE" });
    expect(betaRes.status).toBe(201);
    betaProjectId = betaRes.body.data.project.id as string;

    // Admin creates a task inside Beta
    const betaTaskRes = await request(app)
      .post("/api/v1/tasks")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("X-Tenant-ID", tenantId)
      .send({ projectId: betaProjectId, title: "Secret Beta Task" });
    expect(betaTaskRes.status).toBe(201);
    betaTaskId = betaTaskRes.body.data.task.id as string;

    // 2. Assign Member to Project Alpha ONLY
    const addMemberRes = await request(app)
      .post(`/api/v1/projects/${alphaProjectId}/members`)
      .set("Authorization", `Bearer ${adminToken}`)
      .set("X-Tenant-ID", tenantId)
      .send({ userId: memberId, role: "CONTRIBUTOR" });
    expect(addMemberRes.status).toBe(201);

    // 3. Member lists projects -> sees ONLY Alpha
    const memberList = await request(app)
      .get("/api/v1/projects")
      .set("Authorization", `Bearer ${memberToken}`)
      .set("X-Tenant-ID", tenantId);
    expect(memberList.status).toBe(200);
    const visibleIds = (memberList.body.data.projects as Array<{ id: string }>).map((p) => p.id);
    expect(visibleIds).toEqual([alphaProjectId]);

    // 4. Member querying Beta or Beta's task gets 404 (RLS hides Beta completely)
    const getBetaRes = await request(app)
      .get(`/api/v1/projects/${betaProjectId}`)
      .set("Authorization", `Bearer ${memberToken}`)
      .set("X-Tenant-ID", tenantId);
    expect(getBetaRes.status).toBe(404);

    const getBetaTaskRes = await request(app)
      .get(`/api/v1/tasks/${betaTaskId}`)
      .set("Authorization", `Bearer ${memberToken}`)
      .set("X-Tenant-ID", tenantId);
    expect(getBetaTaskRes.status).toBe(404);

    // 5. Admin still sees BOTH Alpha and Beta
    const adminList = await request(app)
      .get("/api/v1/projects")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("X-Tenant-ID", tenantId);
    expect(adminList.body.data.projects).toHaveLength(2);
  });

  it("supports project archival/unarchival and member removal", async () => {
    const archiveRes = await request(app)
      .post(`/api/v1/projects/${alphaProjectId}/archive`)
      .set("Authorization", `Bearer ${adminToken}`)
      .set("X-Tenant-ID", tenantId);
    expect(archiveRes.status).toBe(200);
    expect(archiveRes.body.data.project.status).toBe("ARCHIVED");

    const unarchiveRes = await request(app)
      .post(`/api/v1/projects/${alphaProjectId}/unarchive`)
      .set("Authorization", `Bearer ${adminToken}`)
      .set("X-Tenant-ID", tenantId);
    expect(unarchiveRes.status).toBe(200);
    expect(unarchiveRes.body.data.project.status).toBe("ACTIVE");

    // Remove Member from Alpha -> Member loses access
    const removeRes = await request(app)
      .delete(`/api/v1/projects/${alphaProjectId}/members/${memberId}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .set("X-Tenant-ID", tenantId);
    expect(removeRes.status).toBe(204);

    const afterRemoveGet = await request(app)
      .get(`/api/v1/projects/${alphaProjectId}`)
      .set("Authorization", `Bearer ${memberToken}`)
      .set("X-Tenant-ID", tenantId);
    expect(afterRemoveGet.status).toBe(404);
  });
});
