import request from "supertest";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { pool, withTenantTransaction } from "../../src/config/database";
import { redis } from "../../src/config/redis";

/**
 * Workspace, member and invitation responses: camelCase like the rest of the API, no
 * internal columns (an invitation's token hash above all), and a project count that follows
 * the same visibility as the project list.
 */
describe("Workspace responses", { timeout: 30000 }, () => {
  const password = "StrongPassword123!";
  const tenantId = uuidv7();
  const stamp = Date.now();
  let adminId: string;
  let adminToken: string;
  let memberId: string;
  let memberToken: string;

  beforeAll(async () => {
    await pool.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'Summary Corp', $2)`, [
      tenantId,
      `summary-corp-${stamp}`,
    ]);
    const admin = await request(app)
      .post("/api/v1/auth/signup")
      .send({ email: `summary_admin_${stamp}@example.com`, password, fullName: "Admin" });
    const member = await request(app)
      .post("/api/v1/auth/signup")
      .send({ email: `summary_member_${stamp}@example.com`, password, fullName: "Member" });
    adminId = admin.body.data.user.id as string;
    adminToken = admin.body.data.accessToken as string;
    memberId = member.body.data.user.id as string;
    memberToken = member.body.data.accessToken as string;
    await pool.query(
      `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'ADMIN'), ($1, $3, 'MEMBER')`,
      [tenantId, adminId, memberId],
    );

    for (const [name, key, visibility] of [
      ["Open Project", "OPN", "WORKSPACE"],
      ["Secret Project", "SEC", "PRIVATE"],
    ] as const) {
      const res = await request(app)
        .post("/api/v1/projects")
        .set("Authorization", `Bearer ${adminToken}`)
        .set("X-Tenant-ID", tenantId)
        .send({ name, key, visibility });
      expect(res.status).toBe(201);
    }
  });

  beforeEach(async () => {
    const rlKeys = await redis.keys("rl:auth:*");
    if (rlKeys.length > 0) await redis.del(...rlKeys);
  });

  afterAll(async () => {
    await pool.query("DELETE FROM tenants WHERE id = $1", [tenantId]);
    await pool.query("DELETE FROM users WHERE id IN ($1, $2)", [adminId, memberId]);
  });

  async function summaryCount(token: string): Promise<number> {
    const res = await request(app)
      .get(`/api/v1/tenants/${tenantId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    return res.body.data.tenant.projectCount as number;
  }

  async function listedCount(token: string): Promise<number> {
    const res = await request(app)
      .get("/api/v1/projects")
      .set("Authorization", `Bearer ${token}`)
      .set("X-Tenant-ID", tenantId);
    expect(res.status).toBe(200);
    return (res.body.data.projects as unknown[]).length;
  }

  it("counts only the projects the member can open", async () => {
    expect(await listedCount(memberToken)).toBe(1);
    expect(await summaryCount(memberToken)).toBe(1);
  });

  it("counts every project for an admin", async () => {
    expect(await listedCount(adminToken)).toBe(2);
    expect(await summaryCount(adminToken)).toBe(2);
  });

  const SNAKE = /^[a-z0-9]+(_[a-z0-9]+)+$/;
  function expectCamelKeys(value: Record<string, unknown>) {
    expect(Object.keys(value).filter((k) => SNAKE.test(k))).toEqual([]);
  }

  it("sends workspaces in camelCase", async () => {
    const list = await request(app)
      .get("/api/v1/tenants")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(list.status).toBe(200);
    const mine = (list.body.data.tenants as Array<Record<string, unknown>>).find(
      (t) => t.id === tenantId,
    )!;
    expect(mine).toEqual({
      id: tenantId,
      name: "Summary Corp",
      slug: `summary-corp-${stamp}`,
      avatarUrl: null,
      enforce2fa: false,
      ssoRequired: false,
      allowedSsoDomains: [],
      membersCanCreateTokens: true,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
      role: "ADMIN",
    });

    const summary = await request(app)
      .get(`/api/v1/tenants/${tenantId}`)
      .set("Authorization", `Bearer ${adminToken}`);
    expectCamelKeys(summary.body.data.tenant as Record<string, unknown>);
    expect(summary.body.data.tenant).toMatchObject({ memberCount: 2, projectCount: 2 });
    expect(summary.body.data.tenant).not.toHaveProperty("deletedAt");
  });

  it("sends workspace and project members in camelCase", async () => {
    const members = await request(app)
      .get(`/api/v1/tenants/${tenantId}/members`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(members.status).toBe(200);
    const rows = members.body.data.members as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(["createdAt", "email", "fullName", "role", "userId"]);
    }

    const projects = await request(app)
      .get("/api/v1/projects")
      .set("Authorization", `Bearer ${adminToken}`)
      .set("X-Tenant-ID", tenantId);
    const projectId = (projects.body.data.projects as Array<{ id: string }>)[0]!.id;
    const projectMembers = await request(app)
      .get(`/api/v1/projects/${projectId}/members`)
      .set("Authorization", `Bearer ${adminToken}`)
      .set("X-Tenant-ID", tenantId);
    expect(projectMembers.status).toBe(200);
    for (const row of projectMembers.body.data.members as Array<Record<string, unknown>>) {
      expect(Object.keys(row).sort()).toEqual(["createdAt", "email", "fullName", "role", "userId"]);
    }
  });

  it("lists pending invitations without the token hash", async () => {
    const invite = await request(app)
      .post(`/api/v1/tenants/${tenantId}/invitations`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ email: `summary_invitee_${stamp}@example.com`, role: "MEMBER" });
    expect(invite.status).toBe(201);

    const list = await request(app)
      .get(`/api/v1/tenants/${tenantId}/invitations`)
      .set("Authorization", `Bearer ${adminToken}`);
    expect(list.status).toBe(200);
    const [row] = list.body.data.invitations as Array<Record<string, unknown>>;
    expect(row).toEqual({
      id: invite.body.data.invitation.id,
      email: `summary_invitee_${stamp}@example.com`,
      role: "MEMBER",
      status: "PENDING",
      invitedBy: adminId,
      expiresAt: expect.any(String),
      createdAt: expect.any(String),
    });
    expect(JSON.stringify(list.body)).not.toMatch(/token_?hash/i);
  });
  describe("invitations", () => {
    async function invite(email: string) {
      return request(app)
        .post(`/api/v1/tenants/${tenantId}/invitations`)
        .set("Authorization", `Bearer ${adminToken}`)
        .send({ email, role: "MEMBER" });
    }

    it("refuses to invite someone who is already a member, in any letter case", async () => {
      const res = await invite(`SUMMARY_MEMBER_${stamp}@EXAMPLE.COM`);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("INVITEE_ALREADY_MEMBER");
    });

    it("refuses a second pending invitation with its own code", async () => {
      const email = `pending_twice_${stamp}@example.com`;
      expect((await invite(email)).status).toBe(201);
      const again = await invite(email.toUpperCase());
      expect(again.status).toBe(409);
      expect(again.body.code).toBe("INVITATION_ALREADY_PENDING");
    });

    it("lets an expired invitation be replaced at once, and marks it EXPIRED", async () => {
      const email = `expired_once_${stamp}@example.com`;
      const first = await invite(email);
      expect(first.status).toBe(201);
      const firstId = first.body.data.invitation.id as string;
      await withTenantTransaction(tenantId, (client) =>
        client.query(
          `UPDATE tenant_invitations SET expires_at = CURRENT_TIMESTAMP - interval '1 minute' WHERE id = $1`,
          [firstId],
        ),
      );

      const second = await invite(email);
      expect(second.status).toBe(201);
      expect(second.body.data.invitation.id).not.toBe(firstId);

      const { rows } = await withTenantTransaction(tenantId, (client) =>
        client.query<{ id: string; status: string }>(
          `SELECT id, status FROM tenant_invitations WHERE tenant_id = $1 AND email = $2`,
          [tenantId, email],
        ),
      );
      expect(Object.fromEntries(rows.map((r) => [r.id, r.status]))).toEqual({
        [firstId]: "EXPIRED",
        [second.body.data.invitation.id as string]: "PENDING",
      });
    });
  });
});
