import request from "supertest";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { pool, withTenantTransaction } from "../../src/config/database";
import { redis } from "../../src/config/redis";
import { auditService } from "../../src/modules/audit/audit.service";

describe("Sprint 14: Streaming Export, Recycle Bin & GDPR Erasure", { timeout: 30000 }, () => {
  const password = "StrongPassword123!";
  const tenantId = uuidv7();
  const stamp = Date.now();
  const ownerEmail = `s14_owner_${stamp}@example.com`;
  const memberEmail = `s14_member_${stamp}@example.com`;

  let ownerId: string;
  let ownerToken: string;
  let memberId: string;
  let memberToken: string;

  let projectId: string;
  let taskId: string;

  beforeAll(async () => {
    await pool.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'GDPR Corp', $2)`, [
      tenantId,
      `gdpr-corp-${stamp}`,
    ]);

    const [r1, r2] = await Promise.all([
      request(app).post("/api/v1/auth/signup").send({
        email: ownerEmail,
        password,
        fullName: "Sprint14 Owner",
      }),
      request(app).post("/api/v1/auth/signup").send({
        email: memberEmail,
        password,
        fullName: "Sprint14 Member",
      }),
    ]);

    ownerId = r1.body.data.user.id as string;
    ownerToken = r1.body.data.accessToken as string;
    memberId = r2.body.data.user.id as string;
    memberToken = r2.body.data.accessToken as string;

    await pool.query(
      `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER'), ($1, $3, 'MEMBER')`,
      [tenantId, ownerId, memberId],
    );

    const projRes = await request(app)
      .post("/api/v1/projects")
      .set("Authorization", `Bearer ${ownerToken}`)
      .set("X-Tenant-ID", tenantId)
      .send({ name: "Compliance Project", key: "COMP" });
    projectId = projRes.body.data.project.id as string;

    const taskRes = await request(app)
      .post("/api/v1/tasks")
      .set("Authorization", `Bearer ${memberToken}`)
      .set("X-Tenant-ID", tenantId)
      .send({ projectId, title: "GDPR Export Task" });
    taskId = taskRes.body.data.task.id as string;
  });

  beforeEach(async () => {
    const rlKeys = await redis.keys("rl:auth:*");
    if (rlKeys.length > 0) await redis.del(...rlKeys);
  });

  afterAll(async () => {
    await pool.query("DELETE FROM tenants WHERE id = $1", [tenantId]);
    await pool.query("DELETE FROM users WHERE id IN ($1, $2)", [ownerId, memberId]);
  });

  it("1. Soft-deletes tasks/projects into 30-day trash and enforces parent-before-child restore", async () => {
    // Soft-delete task
    const delTask = await request(app)
      .delete(`/api/v1/tasks/${taskId}`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .set("X-Tenant-ID", tenantId);
    expect(delTask.status).toBe(204);

    const getDeleted = await request(app)
      .get(`/api/v1/tasks/${taskId}`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .set("X-Tenant-ID", tenantId);
    expect(getDeleted.status).toBe(404);

    // Soft-delete parent project
    const delProj = await request(app)
      .delete(`/api/v1/projects/${projectId}`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .set("X-Tenant-ID", tenantId);
    expect(delProj.status).toBe(204);

    // List trash
    const trashRes = await request(app)
      .get("/api/v1/trash")
      .set("Authorization", `Bearer ${ownerToken}`)
      .set("X-Tenant-ID", tenantId);
    expect(trashRes.status).toBe(200);
    const trashIds = trashRes.body.data.items.map((i: { id: string }) => i.id);
    expect(trashIds).toContain(projectId);
    expect(trashIds).toContain(taskId);

    // Cannot restore task while parent project is deleted
    const restoreTaskEarly = await request(app)
      .post(`/api/v1/trash/${taskId}/restore`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .set("X-Tenant-ID", tenantId);
    expect(restoreTaskEarly.status).toBe(409);
    expect(restoreTaskEarly.body.code).toBe("PARENT_PROJECT_DELETED");

    // Restore project first, then task
    const restoreProj = await request(app)
      .post(`/api/v1/trash/${projectId}/restore`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .set("X-Tenant-ID", tenantId);
    expect(restoreProj.status).toBe(200);

    const restoreTask = await request(app)
      .post(`/api/v1/trash/${taskId}/restore`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .set("X-Tenant-ID", tenantId);
    expect(restoreTask.status).toBe(200);

    const getRestored = await request(app)
      .get(`/api/v1/tasks/${taskId}`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .set("X-Tenant-ID", tenantId);
    expect(getRestored.status).toBe(200);
  });

  it("2. Streams gzipped NDJSON workspace export for OWNER only", async () => {
    const memberExport = await request(app)
      .post(`/api/v1/tenants/${tenantId}/export`)
      .set("Authorization", `Bearer ${memberToken}`);
    expect(memberExport.status).toBe(403);

    const ownerExport = await request(app)
      .post(`/api/v1/tenants/${tenantId}/export`)
      .set("Authorization", `Bearer ${ownerToken}`);
    expect(ownerExport.status).toBe(200);
    expect(ownerExport.headers["content-type"]).toContain("application/x-ndjson");

    const lines = ownerExport.text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { type: string; data: { id: string } });

    expect(lines.some((l) => l.type === "project" && l.data.id === projectId)).toBe(true);
    expect(lines.some((l) => l.type === "task" && l.data.id === taskId)).toBe(true);

    // Ends with a marker that counts every line before it.
    const end = lines[lines.length - 1] as unknown as {
      type: string;
      counts: Record<string, number>;
    };
    expect(end.type).toBe("end");
    const body = lines.slice(0, -1);
    expect(end.counts).toEqual({
      project: body.filter((l) => l.type === "project").length,
      task: body.filter((l) => l.type === "task").length,
      audit_log: body.filter((l) => l.type === "audit_log").length,
    });
    expect(ownerExport.headers["content-disposition"]).toMatch(/export\.ndjson"$/);
  });

  it("3. Enforces sole-OWNER guard, anonymizes PII, revokes JWTs, and preserves audit hash chain", async () => {
    // Sole OWNER cannot anonymize without transferring ownership
    const ownerAnon = await request(app)
      .post("/api/v1/users/me/anonymize")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ currentPassword: password });
    expect(ownerAnon.status).toBe(409);
    expect(ownerAnon.body.code).toBe("SOLE_OWNER_CANNOT_ANONYMIZE");

    // Erasure requires step-up re-auth: wrong / missing password is refused
    const noReauth = await request(app)
      .post("/api/v1/users/me/anonymize")
      .set("Authorization", `Bearer ${memberToken}`);
    expect(noReauth.status).toBe(403);
    expect(noReauth.body.code).toBe("REAUTH_REQUIRED");

    // Member anonymizes account
    const memberAnon = await request(app)
      .post("/api/v1/users/me/anonymize")
      .set("Authorization", `Bearer ${memberToken}`)
      .send({ currentPassword: password });
    expect(memberAnon.status).toBe(200);

    // Tenant-scoped credentials are really gone (FORCE RLS: count under tenant context)
    const leftovers = await withTenantTransaction(tenantId, async (client) => {
      const pats = await client.query(`SELECT 1 FROM personal_access_tokens WHERE user_id = $1`, [
        memberId,
      ]);
      const pms = await client.query(`SELECT 1 FROM project_members WHERE user_id = $1`, [
        memberId,
      ]);
      return { pats: pats.rowCount ?? 0, projectMembers: pms.rowCount ?? 0 };
    });
    expect(leftovers).toEqual({ pats: 0, projectMembers: 0 });

    // Active JWT is immediately rejected via Redis denylist
    const afterJwt = await request(app)
      .get("/api/v1/users/me")
      .set("Authorization", `Bearer ${memberToken}`);
    expect(afterJwt.status).toBe(401);

    // PII scrubbed in Postgres
    const userRow = await pool.query<{
      email: string;
      full_name: string;
      password_hash: string | null;
      deleted_at: Date | null;
    }>(`SELECT email, full_name, password_hash, deleted_at FROM users WHERE id = $1`, [memberId]);
    expect(userRow.rows[0]?.email).toBe(`deleted-${memberId}@anonymized.local`);
    expect(userRow.rows[0]?.full_name).toBe("[Deleted User]");
    expect(userRow.rows[0]?.password_hash).toBeNull();
    expect(userRow.rows[0]?.deleted_at).not.toBeNull();

    // Immutable hash-chained audit_logs remain 100% intact
    const chainCheck = await auditService.verifyChain(tenantId);
    expect(chainCheck.isValid).toBe(true);
  });
});
