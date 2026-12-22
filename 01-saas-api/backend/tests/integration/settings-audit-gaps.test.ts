import request from "supertest";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { pool } from "../../src/config/database";
import { redis } from "../../src/config/redis";
import { signAccessToken } from "../../src/lib/crypto";

/**
 * Settings gaps from frontend/BACKEND_GAPS.md: why a security policy would lock you out,
 * audit log date range and several actions, case-insensitive dropdown options, and names in
 * the custom_field.deleted entry.
 */
describe("Settings and audit gaps", { timeout: 60000 }, () => {
  const password = "StrongPassword123!";
  const stamp = Date.now();
  const tenantId = uuidv7();
  const people = {} as Record<"owner" | "admin", { id: string; email: string; token: string }>;

  const as = (who: keyof typeof people) => ({
    Authorization: `Bearer ${people[who].token}`,
    "X-Tenant-ID": tenantId,
  });
  const withToken = (token: string) => ({ Authorization: `Bearer ${token}` });

  const auditLogs = (query: Record<string, string | string[]>) =>
    request(app).get(`/api/v1/tenants/${tenantId}/audit-logs`).query(query).set(as("admin"));

  /** Audit rows go through the outbox: wait until `query` lists at least `count`. */
  async function waitForAudit(query: Record<string, string | string[]>, count: number) {
    for (let i = 0; i < 50; i++) {
      const res = await auditLogs(query);
      if (((res.body.data?.items as unknown[] | undefined)?.length ?? 0) >= count) return res;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`audit entries for ${JSON.stringify(query)} never arrived`);
  }

  beforeAll(async () => {
    await pool.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'Settings Corp', $2)`, [
      tenantId,
      `settings-corp-${stamp}`,
    ]);
    for (const role of ["owner", "admin"] as const) {
      const email = `settings_${role}_${stamp}@example.com`;
      const res = await request(app)
        .post("/api/v1/auth/signup")
        .send({ email, password, fullName: `Settings ${role}` });
      expect(res.status).toBe(201);
      people[role] = {
        id: res.body.data.user.id as string,
        email,
        token: res.body.data.accessToken as string,
      };
      await pool.query(
        `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, $3)`,
        [tenantId, people[role].id, role.toUpperCase()],
      );
    }
  });

  beforeEach(async () => {
    const rlKeys = await redis.keys("rl:*");
    if (rlKeys.length > 0) await redis.del(...rlKeys);
  });

  afterAll(async () => {
    await pool.query("DELETE FROM tenants WHERE id = $1", [tenantId]);
    await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [
      Object.values(people).map((p) => p.id),
    ]);
  });

  describe("a policy that would lock you out", () => {
    const policy = (body: object, token: string) =>
      request(app).patch(`/api/v1/tenants/${tenantId}/security`).set(withToken(token)).send(body);
    const session = (over: { authMethod?: "password" | "oidc"; mfa?: boolean; email?: string }) =>
      signAccessToken({
        sub: people.owner.id,
        email: over.email ?? people.owner.email,
        authMethod: over.authMethod ?? "password",
        mfa: over.mfa ?? false,
      });

    it("says which rule: 2fa, sso or domain", async () => {
      const mfa = await policy({ enforce2fa: true }, people.owner.token);
      expect(mfa.status).toBe(409);
      expect(mfa.headers["content-type"]).toContain("application/problem+json");
      expect(mfa.body).toMatchObject({ code: "POLICY_WOULD_LOCK_YOU_OUT", reason: "2fa" });

      const noSso = await policy({ ssoRequired: true }, session({ mfa: true }));
      expect(noSso.status).toBe(409);
      expect(noSso.body).toMatchObject({ code: "POLICY_WOULD_LOCK_YOU_OUT", reason: "sso" });

      const domain = await policy(
        { ssoRequired: true, allowedSsoDomains: ["elsewhere.test"] },
        session({ authMethod: "oidc" }),
      );
      expect(domain.status).toBe(409);
      expect(domain.body).toMatchObject({ code: "POLICY_WOULD_LOCK_YOU_OUT", reason: "domain" });

      // Standard members keep their meaning; other errors carry no reason.
      expect(domain.body.status).toBe(409);
      expect(domain.body.title).toBe("Conflict");
      const forbidden = await policy({ enforce2fa: true }, people.admin.token);
      expect(forbidden.status).toBe(403);
      expect(forbidden.body).not.toHaveProperty("reason");

      // Passing the rules goes through.
      const sso = session({ authMethod: "oidc" });
      const ok = await policy({ ssoRequired: true, allowedSsoDomains: ["example.com"] }, sso);
      expect(ok.status).toBe(200);
      const reset = await policy({ ssoRequired: false, allowedSsoDomains: [] }, sso);
      expect(reset.status).toBe(200);
    });
  });

  describe("dropdown options", () => {
    const create = (options: string[], key: string) =>
      request(app)
        .post("/api/v1/custom-fields")
        .set(as("admin"))
        .send({ name: `Opt ${key}`, fieldKey: key, fieldType: "DROPDOWN", options });

    it("are unique regardless of case and spaces, on create and edit", async () => {
      const dupe = await create(["High", " high "], "dupe_create");
      expect(dupe.status).toBe(422);
      expect(dupe.body.code).toBe("VALIDATION_ERROR");
      expect(dupe.body.errors[0]).toMatchObject({
        field: "body.options",
        message: "Options must be unique",
      });

      const created = await create(["Low", "High"], "level");
      expect(created.status).toBe(201);
      const id = created.body.data.customField.id as string;
      const patch = (options: string[]) =>
        request(app).patch(`/api/v1/custom-fields/${id}`).set(as("admin")).send({ options });

      const clash = await patch(["Low", "High", "HIGH"]);
      expect(clash.status).toBe(422);
      expect(clash.body.code).toBe("VALIDATION_ERROR");
      expect(clash.body.errors[0]).toMatchObject({
        field: "body.options",
        message: "Options must be unique",
      });

      // Changing an option's case is not a duplicate.
      const recased = await patch(["low", "High", "Medium"]);
      expect(recased.status).toBe(200);
      expect(recased.body.data.customField.options).toEqual(["low", "High", "Medium"]);
    });
  });

  describe("deleting a custom field", () => {
    it("names the field in the audit entry", async () => {
      const created = await request(app)
        .post("/api/v1/custom-fields")
        .set(as("admin"))
        .send({ name: "Sprint goal", fieldKey: "sprint_goal", fieldType: "TEXT" });
      expect(created.status).toBe(201);
      const id = created.body.data.customField.id as string;
      expect(
        (await request(app).delete(`/api/v1/custom-fields/${id}`).set(as("admin"))).status,
      ).toBe(204);

      const res = await waitForAudit({ action: "custom_field.deleted", resourceId: id }, 1);
      expect(res.body.data.items[0]).toMatchObject({
        action: "custom_field.deleted",
        resourceType: "custom_field",
        resourceId: id,
        payload: { fieldName: "Sprint goal", fieldKey: "sprint_goal" },
      });
    });
  });

  describe("audit log filters", () => {
    let fieldId: string;
    let projectId: string;
    let before: string;

    beforeAll(async () => {
      // Entries keep the time of the action, so earlier tests' entries fall before this.
      await new Promise((r) => setTimeout(r, 20));
      before = new Date().toISOString();
      const field = await request(app)
        .post("/api/v1/custom-fields")
        .set(as("admin"))
        .send({ name: "Range", fieldKey: "range_field", fieldType: "TEXT" });
      fieldId = field.body.data.customField.id as string;
      await request(app)
        .patch(`/api/v1/custom-fields/${fieldId}`)
        .set(as("admin"))
        .send({ name: "Range 2" });
      const project = await request(app)
        .post("/api/v1/projects")
        .set(as("admin"))
        .send({ name: "Ranged", key: "RNG" });
      projectId = project.body.data.project.id as string;
      await waitForAudit({ resourceId: fieldId }, 2);
      await waitForAudit({ resourceId: projectId }, 1);
    });

    const actionsOf = (res: request.Response) =>
      (res.body.data.items as Array<{ action: string }>).map((i) => i.action);

    it("take several actions, comma-separated, exact or prefixes", async () => {
      const both = await auditLogs({ action: "custom_field.,project.created", from: before });
      expect(both.status).toBe(200);
      expect(actionsOf(both)).toEqual([
        "project.created",
        "custom_field.updated",
        "custom_field.created",
      ]);

      const exact = await auditLogs({
        action: "custom_field.created, project.created,project.created",
        from: before,
      });
      expect(actionsOf(exact)).toEqual(["project.created", "custom_field.created"]);

      // `_` is not a wildcard: `custom.field.` matches nothing here.
      expect(actionsOf(await auditLogs({ action: "custom.field.", from: before }))).toEqual([]);

      const tooMany = await auditLogs({
        action: Array.from({ length: 21 }, (_, n) => `a${n}.`).join(","),
      });
      expect(tooMany.status).toBe(422);
      expect((await auditLogs({ action: "Task.Created" })).status).toBe(422);
    });

    it("take a time range, from inclusive and to exclusive", async () => {
      const all = await auditLogs({ from: before, action: "custom_field.,project." });
      const items = all.body.data.items as Array<{ createdAt: string; action: string }>;
      expect(items).toHaveLength(3);
      const newest = items[0]!.createdAt;
      const oldest = items[2]!.createdAt;

      // `to` leaves out the entry at exactly that moment; `from` keeps it.
      const upTo = await auditLogs({ from: before, to: newest, action: "custom_field.,project." });
      expect(actionsOf(upTo)).toEqual(["custom_field.updated", "custom_field.created"]);
      const fromOldest = await auditLogs({ from: oldest, action: "custom_field." });
      expect(actionsOf(fromOldest)).toEqual(["custom_field.updated", "custom_field.created"]);

      // Offsets and plain dates both work.
      const later = new Date(Date.now() + 60_000);
      const offset = `${later.toISOString().slice(0, 19)}+00:00`;
      expect(actionsOf(await auditLogs({ from: offset }))).toEqual([]);
      expect(actionsOf(await auditLogs({ to: "2000-01-01" }))).toEqual([]);
      const today = new Date().toISOString().slice(0, 10);
      expect(
        actionsOf(await auditLogs({ from: "2000-01-01", to: "2999-01-01", resourceId: fieldId })),
      ).toEqual(["custom_field.updated", "custom_field.created"]);
      expect((await auditLogs({ from: today })).status).toBe(200);
    });

    it("keep keyset pages inside the range", async () => {
      const query = { from: before, action: "custom_field.,project.", limit: "1" };
      const seen: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 5; page++) {
        const res = await auditLogs(cursor ? { ...query, cursor } : query);
        expect(res.status).toBe(200);
        seen.push(...actionsOf(res));
        cursor = (res.body.data.pageInfo.endCursor as string | null) ?? undefined;
        if (!cursor) break;
      }
      expect(seen).toEqual(["project.created", "custom_field.updated", "custom_field.created"]);
    });

    it("refuse a bad range", async () => {
      const backwards = await auditLogs({ from: "2026-12-02", to: "2026-12-01" });
      expect(backwards.status).toBe(422);
      expect(backwards.body.code).toBe("VALIDATION_ERROR");
      expect(backwards.body.errors[0].field).toBe("query.to");
      expect((await auditLogs({ from: "2026-12-01", to: "2026-12-01" })).status).toBe(422);
      expect((await auditLogs({ from: "yesterday" })).status).toBe(422);
      expect((await auditLogs({ to: "2026-12-01T10:00:00" })).status).toBe(422);
    });
  });
});
