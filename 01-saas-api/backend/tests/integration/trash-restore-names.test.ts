import request from "supertest";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { pool, withTenantTransaction } from "../../src/config/database";
import { redis } from "../../src/config/redis";
import { auditSafeWebhookUrl } from "../../src/modules/webhooks/webhook.service";
import { outboxRelayService } from "../../src/services/outbox-relay.service";

/**
 * Trash items and restores name things by key (WEB-7), and the audit entries for restores,
 * token revokes and webhook deletes carry a name the log can show.
 */
describe("Trash and integration names", { timeout: 30000 }, () => {
  const password = "StrongPassword123!";
  const stamp = Date.now();
  const tenantId = uuidv7();
  let adminId: string;
  let adminToken: string;
  let projectId: string;

  const asAdmin = () => ({ Authorization: `Bearer ${adminToken}`, "X-Tenant-ID": tenantId });

  const auditPayload = async (action: string, resourceId: string) => {
    await outboxRelayService.trigger();
    return withTenantTransaction(tenantId, async (client) => {
      const res = await client.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM audit_logs
         WHERE tenant_id = $1 AND action = $2 AND resource_id = $3
         ORDER BY seq DESC LIMIT 1`,
        [tenantId, action, resourceId],
      );
      return res.rows[0]?.payload;
    });
  };

  const createTask = async (title: string, parentTaskId?: string) => {
    const res = await request(app)
      .post("/api/v1/tasks")
      .set(asAdmin())
      .send({ projectId, title, ...(parentTaskId ? { parentTaskId } : {}) });
    expect(res.status).toBe(201);
    return res.body.data.task as { id: string; number: number };
  };

  beforeAll(async () => {
    await pool.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'Names Corp', $2)`, [
      tenantId,
      `names-corp-${stamp}`,
    ]);
    const res = await request(app)
      .post("/api/v1/auth/signup")
      .send({ email: `names_admin_${stamp}@example.com`, password, fullName: "Names Admin" });
    expect(res.status).toBe(201);
    adminId = res.body.data.user.id as string;
    adminToken = res.body.data.accessToken as string;
    await pool.query(
      `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'ADMIN')`,
      [tenantId, adminId],
    );
    const project = await request(app)
      .post("/api/v1/projects")
      .set(asAdmin())
      .send({ name: "Names Project", key: "NAM" });
    expect(project.status).toBe(201);
    projectId = project.body.data.project.id as string;
  });

  beforeEach(async () => {
    const rlKeys = await redis.keys("rl:*");
    if (rlKeys.length > 0) await redis.del(...rlKeys);
  });

  afterAll(async () => {
    await pool.query("DELETE FROM tenants WHERE id = $1", [tenantId]);
    await pool.query("DELETE FROM users WHERE id = $1", [adminId]);
  });

  it("names a trashed subtask's parent by number and title, in the trash or not", async () => {
    const parent = await createTask("Live parent");
    const child = await createTask("Lone subtask", parent.id);
    expect((await request(app).delete(`/api/v1/tasks/${child.id}`).set(asAdmin())).status).toBe(
      204,
    );

    const trashedParent = await createTask("Trashed parent");
    const trashedChild = await createTask("Trashed with it", trashedParent.id);
    expect(
      (await request(app).delete(`/api/v1/tasks/${trashedParent.id}`).set(asAdmin())).status,
    ).toBe(204);

    const trash = await request(app).get("/api/v1/trash").set(asAdmin());
    expect(trash.status).toBe(200);
    const byId = new Map(
      (trash.body.data.items as Array<Record<string, unknown>>).map((i) => [i.id, i]),
    );
    expect(byId.get(child.id)).toMatchObject({
      parentTaskId: parent.id,
      parentTaskNumber: parent.number,
      parentTaskTitle: "Live parent",
      projectKey: "NAM",
    });
    expect(byId.get(trashedChild.id)).toMatchObject({
      parentTaskId: trashedParent.id,
      parentTaskNumber: trashedParent.number,
      parentTaskTitle: "Trashed parent",
    });
    expect(byId.get(trashedParent.id)).toMatchObject({
      parentTaskId: null,
      parentTaskNumber: null,
      parentTaskTitle: null,
    });

    // Restoring answers with the task's key and records it in the audit log.
    const restored = await request(app).post(`/api/v1/trash/${child.id}/restore`).set(asAdmin());
    expect(restored.status).toBe(200);
    expect(restored.body.data.restored).toEqual({
      id: child.id,
      entityType: "TASK",
      title: "Lone subtask",
      projectKey: "NAM",
      taskNumber: child.number,
      taskKey: `NAM-${child.number}`,
    });
    expect(await auditPayload("task.restored", child.id)).toEqual({
      taskKey: `NAM-${child.number}`,
      title: "Lone subtask",
    });
  });

  it("answers a project restore with its resulting key, new or not", async () => {
    const make = (name: string, key: string) =>
      request(app).post("/api/v1/projects").set(asAdmin()).send({ name, key });

    const kept = await make("Kept key", "KEPT");
    const keptId = kept.body.data.project.id as string;
    expect((await request(app).delete(`/api/v1/projects/${keptId}`).set(asAdmin())).status).toBe(
      204,
    );
    const plain = await request(app).post(`/api/v1/trash/${keptId}/restore`).set(asAdmin());
    expect(plain.status).toBe(200);
    expect(plain.body.data.restored).toEqual({
      id: keptId,
      entityType: "PROJECT",
      title: "Kept key",
      projectKey: "KEPT",
      taskNumber: null,
      taskKey: null,
    });
    expect(await auditPayload("project.restored", keptId)).toEqual({
      projectName: "Kept key",
      projectKey: "KEPT",
    });

    const old = await make("Old taken", "TAKEN");
    const oldId = old.body.data.project.id as string;
    expect((await request(app).delete(`/api/v1/projects/${oldId}`).set(asAdmin())).status).toBe(
      204,
    );
    expect((await make("New taken", "TAKEN")).status).toBe(201);
    const renamed = await request(app)
      .post(`/api/v1/trash/${oldId}/restore`)
      .set(asAdmin())
      .send({ key: "oldtk" });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data.restored).toMatchObject({ projectKey: "OLDTK", taskKey: null });
    expect(await auditPayload("project.restored", oldId)).toEqual({
      projectName: "Old taken",
      projectKey: "OLDTK",
      previousKey: "TAKEN",
      key: "OLDTK",
    });
  });

  it("records the token's name when a token is revoked", async () => {
    const made = await request(app)
      .post("/api/v1/pats")
      .set(asAdmin())
      .send({ name: "CI deploy", scopes: ["tasks:read"] });
    expect(made.status).toBe(201);
    const patId = made.body.data.pat.id as string;
    expect((await request(app).delete(`/api/v1/pats/${patId}`).set(asAdmin())).status).toBe(204);
    expect(await auditPayload("pat.revoked", patId)).toMatchObject({
      ownerId: adminId,
      tokenName: "CI deploy",
    });
  });

  it("records webhook URLs without credentials or query string", async () => {
    const made = await request(app)
      .post("/api/v1/webhooks")
      .set(asAdmin())
      .send({
        url: "https://bot:hunter2@hooks.example.com/in/abc?token=s3cret#frag",
        events: ["task.created"],
      });
    expect(made.status).toBe(201);
    const id = made.body.data.subscription.id as string;
    const updated = await request(app)
      .patch(`/api/v1/webhooks/${id}`)
      .set(asAdmin())
      .send({ url: "https://hooks.example.com/in/def?sig=t0psecret" });
    expect(updated.status).toBe(200);
    expect((await request(app).delete(`/api/v1/webhooks/${id}`).set(asAdmin())).status).toBe(204);

    const created = await auditPayload("webhook.created", id);
    expect(created).toEqual({ url: "https://hooks.example.com/in/abc", events: ["task.created"] });
    const changed = await auditPayload("webhook.updated", id);
    expect(changed).toEqual({ updates: { url: "https://hooks.example.com/in/def" } });
    const deleted = await auditPayload("webhook.deleted", id);
    expect(deleted).toEqual({ url: "https://hooks.example.com/in/def" });
    for (const payload of [created, changed, deleted]) {
      expect(JSON.stringify(payload)).not.toMatch(/hunter2|s3cret|t0psecret|bot/);
    }
  });

  it("strips userinfo, query and fragment from a URL for the audit log", () => {
    expect(auditSafeWebhookUrl("https://u:p@example.com:8443/a/b?x=1#y")).toBe(
      "https://example.com:8443/a/b",
    );
    expect(auditSafeWebhookUrl("https://example.com")).toBe("https://example.com/");
    expect(auditSafeWebhookUrl("not a url")).toBeNull();
  });
});
