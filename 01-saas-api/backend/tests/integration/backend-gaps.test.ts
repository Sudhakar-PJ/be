import request from "supertest";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { pool, withTenantTransaction } from "../../src/config/database";
import { redis } from "../../src/config/redis";

/**
 * Fixes for the gaps the frontend found (frontend/BACKEND_GAPS.md), one describe each.
 * A workspace with one person per role.
 */
describe("Backend gaps", { timeout: 60000 }, () => {
  const password = "StrongPassword123!";
  const stamp = Date.now();
  const tenantId = uuidv7();
  const people = {} as Record<
    "owner" | "admin" | "member" | "viewer",
    { id: string; token: string }
  >;
  let projectId: string;

  const as = (who: keyof typeof people) => ({
    Authorization: `Bearer ${people[who].token}`,
    "X-Tenant-ID": tenantId,
  });

  beforeAll(async () => {
    await pool.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'Gaps Corp', $2)`, [
      tenantId,
      `gaps-corp-${stamp}`,
    ]);
    for (const role of ["owner", "admin", "member", "viewer"] as const) {
      const res = await request(app)
        .post("/api/v1/auth/signup")
        .send({ email: `gaps_${role}_${stamp}@example.com`, password, fullName: `Gaps ${role}` });
      expect(res.status).toBe(201);
      people[role] = {
        id: res.body.data.user.id as string,
        token: res.body.data.accessToken as string,
      };
      await pool.query(
        `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, $3)`,
        [tenantId, people[role].id, role.toUpperCase()],
      );
    }
    const project = await request(app)
      .post("/api/v1/projects")
      .set(as("admin"))
      .send({ name: "Gaps Project", key: "GAP" });
    expect(project.status).toBe(201);
    projectId = project.body.data.project.id as string;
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

  describe("archived projects", () => {
    it("refuse new tasks until unarchived", async () => {
      expect(
        (await request(app).post(`/api/v1/projects/${projectId}/archive`).set(as("admin"))).status,
      ).toBe(200);

      const refused = await request(app)
        .post("/api/v1/tasks")
        .set(as("member"))
        .send({ projectId, title: "Too late" });
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe("PROJECT_ARCHIVED");

      expect(
        (await request(app).post(`/api/v1/projects/${projectId}/unarchive`).set(as("admin")))
          .status,
      ).toBe(200);
      const created = await request(app)
        .post("/api/v1/tasks")
        .set(as("member"))
        .send({ projectId, title: "Back in business" });
      expect(created.status).toBe(201);
    });
  });
  describe("creating a workspace", () => {
    const created: string[] = [];
    afterAll(async () => {
      if (created.length)
        await pool.query("DELETE FROM tenants WHERE id = ANY($1::uuid[])", [created]);
    });

    it("runs once per Idempotency-Key and replays the first answer", async () => {
      const key = uuidv7();
      const body = { name: "Retry Co", slug: `retry-co-${stamp}` };
      const send = () =>
        request(app)
          .post("/api/v1/tenants")
          .set("Authorization", `Bearer ${people.member.token}`)
          .set("Idempotency-Key", key)
          .send(body);

      const first = await send();
      expect(first.status).toBe(201);
      created.push(first.body.data.tenant.id as string);
      const second = await send();
      expect(second.status).toBe(201);
      expect(second.headers["x-cache-lookup"]).toBe("HIT-IDEMPOTENT");
      expect(second.body.data.tenant.id).toBe(first.body.data.tenant.id);

      const { rows } = await pool.query(`SELECT id FROM tenants WHERE slug = $1`, [body.slug]);
      expect(rows).toHaveLength(1);

      // The key belongs to this user: someone else using the same key isn't replayed to.
      const other = await request(app)
        .post("/api/v1/tenants")
        .set("Authorization", `Bearer ${people.viewer.token}`)
        .set("Idempotency-Key", key)
        .send({ name: "Other Co", slug: `other-co-${stamp}` });
      expect(other.status).toBe(201);
      expect(other.headers["x-cache-lookup"]).toBeUndefined();
      created.push(other.body.data.tenant.id as string);
    });

    it("names a taken slug with its own code", async () => {
      const res = await request(app)
        .post("/api/v1/tenants")
        .set("Authorization", `Bearer ${people.member.token}`)
        .send({ name: "Gaps again", slug: `GAPS-CORP-${stamp}`.toLowerCase() });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("WORKSPACE_SLUG_TAKEN");
    });
  });
  describe("members:read tokens", () => {
    async function mintPat(scopes: string[]) {
      const res = await request(app)
        .post("/api/v1/pats")
        .set(as("admin"))
        .send({ name: `members ${scopes.join(",")}`, scopes });
      return res;
    }

    it("list the token's own workspace members, and nothing more", async () => {
      const pat = await mintPat(["members:read"]);
      expect(pat.status).toBe(201);
      const token = pat.body.data.pat.rawToken as string;

      const list = await request(app)
        .get(`/api/v1/tenants/${tenantId}/members`)
        .set("Authorization", `Bearer ${token}`);
      expect(list.status).toBe(200);
      expect(list.body.data.members).toHaveLength(4);

      // Another workspace: refused, the token is bound to its own.
      const elsewhere = await request(app)
        .get(`/api/v1/tenants/${uuidv7()}/members`)
        .set("Authorization", `Bearer ${token}`);
      expect(elsewhere.status).toBe(403);

      // Changing members still needs a signed-in person.
      const change = await request(app)
        .patch(`/api/v1/tenants/${tenantId}/members/${people.viewer.id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ role: "MEMBER" });
      expect(change.status).toBe(403);
      expect(change.body.code).toBe("PAT_ACTION_DISALLOWED");
    });

    it("need the scope", async () => {
      const pat = await mintPat(["tasks:read"]);
      const list = await request(app)
        .get(`/api/v1/tenants/${tenantId}/members`)
        .set("Authorization", `Bearer ${pat.body.data.pat.rawToken as string}`);
      expect(list.status).toBe(403);
    });

    it("can't be asked for members:write, which no route takes", async () => {
      const pat = await mintPat(["members:write"]);
      expect(pat.status).toBe(422);
    });
  });
  describe("revoking tokens", () => {
    it("lets someone lowered to VIEWER revoke their own token, not anyone else's", async () => {
      const mine = await request(app)
        .post("/api/v1/pats")
        .set(as("viewer"))
        .send({ name: "viewer cannot create", scopes: ["tasks:read"] });
      expect(mine.status).toBe(403); // creating still needs MEMBER

      // A token made while the person was a MEMBER, then the role was lowered.
      await pool.query(
        `UPDATE tenant_members SET role = 'MEMBER' WHERE tenant_id = $1 AND user_id = $2`,
        [tenantId, people.viewer.id],
      );
      await redis.del(...(await redis.keys(`*${people.viewer.id}*`)));
      const made = await request(app)
        .post("/api/v1/pats")
        .set(as("viewer"))
        .send({ name: "made as member", scopes: ["tasks:read"] });
      expect(made.status).toBe(201);
      await pool.query(
        `UPDATE tenant_members SET role = 'VIEWER' WHERE tenant_id = $1 AND user_id = $2`,
        [tenantId, people.viewer.id],
      );
      await redis.del(...(await redis.keys(`*${people.viewer.id}*`)));

      const others = await request(app)
        .post("/api/v1/pats")
        .set(as("member"))
        .send({ name: "member token", scopes: ["tasks:read"] });
      expect(others.status).toBe(201);

      const notMine = await request(app)
        .delete(`/api/v1/pats/${others.body.data.pat.id as string}`)
        .set(as("viewer"));
      expect(notMine.status).toBe(403);

      const own = await request(app)
        .delete(`/api/v1/pats/${made.body.data.pat.id as string}`)
        .set(as("viewer"));
      expect(own.status).toBe(204);
    });
  });
  describe("restoring a project whose key was reused", () => {
    it("restores it under a new key", async () => {
      const make = (name: string) =>
        request(app).post("/api/v1/projects").set(as("admin")).send({ name, key: "REUSE" });
      const old = await make("Old reuse");
      expect(old.status).toBe(201);
      const oldId = old.body.data.project.id as string;
      expect((await request(app).delete(`/api/v1/projects/${oldId}`).set(as("admin"))).status).toBe(
        204,
      );
      expect((await make("New reuse")).status).toBe(201);

      const plain = await request(app).post(`/api/v1/trash/${oldId}/restore`).set(as("admin"));
      expect(plain.status).toBe(409);
      expect(plain.body.code).toBe("PROJECT_KEY_ALREADY_EXISTS");

      const stillTaken = await request(app)
        .post(`/api/v1/trash/${oldId}/restore`)
        .set(as("admin"))
        .send({ key: "reuse" });
      expect(stillTaken.status).toBe(409);

      const invalid = await request(app)
        .post(`/api/v1/trash/${oldId}/restore`)
        .set(as("admin"))
        .send({ key: "no spaces" });
      expect(invalid.status).toBe(422);

      const renamed = await request(app)
        .post(`/api/v1/trash/${oldId}/restore`)
        .set(as("admin"))
        .send({ key: "oldre" });
      expect(renamed.status).toBe(200);

      const project = await request(app).get(`/api/v1/projects/${oldId}`).set(as("admin"));
      expect(project.status).toBe(200);
      expect(project.body.data.project.key).toBe("OLDRE");
    });
  });
  describe("API contract", () => {
    it("returns the full profile with a refresh, so a page load needs one request", async () => {
      const login = await request(app)
        .post("/api/v1/auth/login")
        .send({ email: `gaps_member_${stamp}@example.com`, password });
      expect(login.status).toBe(200);
      const cookie = (login.headers["set-cookie"] as unknown as string[]).find((c) =>
        c.startsWith("refreshToken="),
      )!;
      const refreshed = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", [cookie.split(";")[0]!])
        .send();
      expect(refreshed.status).toBe(200);

      const me = await request(app)
        .get("/api/v1/users/me")
        .set("Authorization", `Bearer ${refreshed.body.data.accessToken as string}`);
      expect(refreshed.body.data.user).toEqual(me.body.data.user);
    });

    it("lets the browser read X-Cache-Lookup", async () => {
      const res = await request(app)
        .get("/api/v1/users/me")
        .set("Origin", "http://localhost:3000")
        .set(as("member"));
      expect(String(res.headers["access-control-expose-headers"])).toContain("X-Cache-Lookup");
    });
  });
  describe("members", () => {
    it("lets anyone leave, but only owners remove others", async () => {
      const extra = await request(app)
        .post("/api/v1/auth/signup")
        .send({
          email: `gaps_leaver_${stamp}@example.com`,
          password,
          fullName: "Gaps leaver",
        });
      const leaver = {
        id: extra.body.data.user.id as string,
        token: extra.body.data.accessToken as string,
      };
      await pool.query(
        `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'ADMIN')`,
        [tenantId, leaver.id],
      );
      try {
        // An admin can't remove someone else...
        const removeOther = await request(app)
          .delete(`/api/v1/tenants/${tenantId}/members/${people.viewer.id}`)
          .set({ Authorization: `Bearer ${leaver.token}` });
        expect(removeOther.status).toBe(403);

        // ...but can leave.
        const leave = await request(app)
          .delete(`/api/v1/tenants/${tenantId}/members/${leaver.id}`)
          .set({ Authorization: `Bearer ${leaver.token}` });
        expect(leave.status).toBe(204);

        const after = await request(app)
          .get(`/api/v1/tenants/${tenantId}`)
          .set({ Authorization: `Bearer ${leaver.token}` });
        expect(after.status).toBe(403);
      } finally {
        await pool.query("DELETE FROM users WHERE id = $1", [leaver.id]);
      }
    });

    it("keeps the last owner from leaving", async () => {
      const res = await request(app)
        .delete(`/api/v1/tenants/${tenantId}/members/${people.owner.id}`)
        .set(as("owner"));
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("LAST_OWNER_REQUIRED");
    });
  });

  describe("resending an invitation", () => {
    it("sends a new link, kills the old one and extends the expiry", async () => {
      const created = await request(app)
        .post(`/api/v1/tenants/${tenantId}/invitations`)
        .set(as("admin"))
        .send({ email: `gaps_resend_${stamp}@example.com`, role: "VIEWER" });
      expect(created.status).toBe(201);
      const inviteId = created.body.data.invitation.id as string;
      const oldToken = created.body.data.inviteToken as string;

      const resent = await request(app)
        .post(`/api/v1/tenants/${tenantId}/invitations/${inviteId}/resend`)
        .set(as("admin"));
      expect(resent.status).toBe(200);
      const newToken = resent.body.data.inviteToken as string;
      expect(newToken).not.toBe(oldToken);
      expect(resent.body.data.invitation).toMatchObject({ id: inviteId, status: "PENDING" });
      expect(new Date(resent.body.data.invitation.expiresAt as string).getTime()).toBeGreaterThan(
        Date.now() + 6 * 24 * 60 * 60 * 1000,
      );

      expect((await request(app).get(`/api/v1/invitations/${oldToken}`)).status).toBe(404);
      expect((await request(app).get(`/api/v1/invitations/${newToken}`)).status).toBe(200);

      // Members can't resend; a withdrawn invitation can't be.
      const asMember = await request(app)
        .post(`/api/v1/tenants/${tenantId}/invitations/${inviteId}/resend`)
        .set(as("member"));
      expect(asMember.status).toBe(403);
      await request(app)
        .delete(`/api/v1/tenants/${tenantId}/invitations/${inviteId}`)
        .set(as("admin"));
      const withdrawn = await request(app)
        .post(`/api/v1/tenants/${tenantId}/invitations/${inviteId}/resend`)
        .set(as("admin"));
      expect(withdrawn.status).toBe(404);
      expect(withdrawn.body.code).toBe("INVITATION_NOT_FOUND");
    });
  });
  describe("project list filters", () => {
    it("filters by status and searches name or key literally", async () => {
      const made: string[] = [];
      for (const [name, key] of [
        ["Apollo 100% done", "APL"],
        ["Zephyr", "ZEP"],
      ]) {
        const res = await request(app)
          .post("/api/v1/projects")
          .set(as("admin"))
          .send({ name, key });
        expect(res.status).toBe(201);
        made.push(res.body.data.project.id as string);
      }
      await request(app).post(`/api/v1/projects/${made[1]}/archive`).set(as("admin"));

      const names = async (query: Record<string, string>) => {
        const res = await request(app).get("/api/v1/projects").query(query).set(as("viewer"));
        expect(res.status).toBe(200);
        return (res.body.data.projects as { name: string }[]).map((p) => p.name).sort();
      };

      expect(await names({ status: "ARCHIVED" })).toEqual(["Zephyr"]);
      expect(await names({ status: "ACTIVE" })).not.toContain("Zephyr");
      expect(await names({ q: "zep" })).toEqual(["Zephyr"]);
      expect(await names({ q: "gap" })).toEqual(["Gaps Project"]);
      expect(await names({ q: "100%" })).toEqual(["Apollo 100% done"]);
      // % is literal, not a wildcard.
      expect(await names({ q: "%" })).toEqual(["Apollo 100% done"]);
      expect(await names({ q: "zep", status: "ACTIVE" })).toEqual([]);

      const bad = await request(app)
        .get("/api/v1/projects")
        .query({ status: "GONE" })
        .set(as("viewer"));
      expect(bad.status).toBe(422);
    });
  });
  describe("editing a custom field", () => {
    it("renames, adds options and refuses removing one tasks still use", async () => {
      const created = await request(app)
        .post("/api/v1/custom-fields")
        .set(as("admin"))
        .send({
          projectId,
          name: "Envv",
          fieldKey: "env",
          fieldType: "DROPDOWN",
          options: ["dev", "prod"],
        });
      expect(created.status).toBe(201);
      const id = created.body.data.customField.id as string;
      const patch = (body: object, who: "admin" | "member" = "admin") =>
        request(app).patch(`/api/v1/custom-fields/${id}`).set(as(who)).send(body);

      const renamed = await patch({ name: "Environment", options: ["dev", "staging", "prod"] });
      expect(renamed.status).toBe(200);
      expect(renamed.body.data.customField).toMatchObject({
        name: "Environment",
        fieldKey: "env",
        fieldType: "DROPDOWN",
        options: ["dev", "staging", "prod"],
      });

      const task = await request(app)
        .post("/api/v1/tasks")
        .set(as("member"))
        .send({ projectId, title: "Uses prod", customFieldValues: { env: "prod" } });
      expect(task.status).toBe(201);

      const inUse = await patch({ options: ["dev", "staging"] });
      expect(inUse.status).toBe(409);
      expect(inUse.body.code).toBe("CUSTOM_FIELD_OPTION_IN_USE");
      expect(inUse.body.detail).toContain("'prod'");

      // An unused option can go.
      expect((await patch({ options: ["dev", "prod"] })).status).toBe(200);

      expect((await patch({ fieldKey: "other" })).status).toBe(422);
      expect((await patch({})).status).toBe(422);
      expect((await patch({ options: ["a", "a"] })).status).toBe(422);
      expect((await patch({ name: "Nope" }, "member")).status).toBe(403);

      const text = await request(app)
        .post("/api/v1/custom-fields")
        .set(as("admin"))
        .send({ name: "Notes", fieldKey: "notes", fieldType: "TEXT" });
      const noOptions = await request(app)
        .patch(`/api/v1/custom-fields/${text.body.data.customField.id as string}`)
        .set(as("admin"))
        .send({ options: ["x"] });
      expect(noOptions.status).toBe(422);
      expect(noOptions.body.errors[0].field).toBe("body.options");

      const missing = await request(app)
        .patch(`/api/v1/custom-fields/${uuidv7()}`)
        .set(as("admin"))
        .send({ isRequired: true });
      expect(missing.status).toBe(404);
    });
  });
  describe("security policy", () => {
    const policy = (body: object, who: "owner" | "admin" = "owner") =>
      request(app).patch(`/api/v1/tenants/${tenantId}/security`).set(as(who)).send(body);

    it("lists the allowed domains, and owners change them", async () => {
      const before = await request(app).get(`/api/v1/tenants/${tenantId}`).set(as("viewer"));
      expect(before.body.data.tenant.allowedSsoDomains).toEqual([]);

      const res = await policy({
        allowedSsoDomains: [" Example.com", "example.com", "corp.example.org"],
      });
      expect(res.status).toBe(200);
      expect(res.body.data.tenant).toMatchObject({
        enforce2fa: false,
        ssoRequired: false,
        allowedSsoDomains: ["example.com", "corp.example.org"],
      });

      expect((await policy({ allowedSsoDomains: ["not a domain"] })).status).toBe(422);
      expect((await policy({})).status).toBe(422);
      expect((await policy({ plan: "ENTERPRISE" })).status).toBe(422);
      expect((await policy({ allowedSsoDomains: [] }, "admin")).status).toBe(403);
      expect((await policy({ allowedSsoDomains: [] })).body.data.tenant.allowedSsoDomains).toEqual(
        [],
      );
    });

    it("lets owners keep access tokens to admins and owners", async () => {
      const make = (who: "member" | "admin") =>
        request(app)
          .post("/api/v1/pats")
          .set(as(who))
          .send({ name: `policy ${who}`, scopes: ["projects:read"] });

      expect((await make("member")).status).toBe(201);
      const off = await policy({ membersCanCreateTokens: false });
      expect(off.status).toBe(200);
      expect(off.body.data.tenant.membersCanCreateTokens).toBe(false);

      const refused = await make("member");
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe("MEMBER_TOKENS_DISABLED");
      expect((await make("admin")).status).toBe(201);

      expect((await policy({ membersCanCreateTokens: true })).status).toBe(200);
      expect((await make("member")).status).toBe(201);
    });

    it("refuses a policy that would lock out the owner making it", async () => {
      // This session neither passed 2FA nor signed in with SSO.
      const mfa = await policy({ enforce2fa: true });
      expect(mfa.status).toBe(409);
      expect(mfa.body.code).toBe("POLICY_WOULD_LOCK_YOU_OUT");
      const sso = await policy({ ssoRequired: true });
      expect(sso.status).toBe(409);
      expect(sso.body.code).toBe("POLICY_WOULD_LOCK_YOU_OUT");

      const row = await pool.query<{ enforce_2fa: boolean; sso_required: boolean }>(
        "SELECT enforce_2fa, sso_required FROM tenants WHERE id = $1",
        [tenantId],
      );
      expect(row.rows[0]).toEqual({ enforce_2fa: false, sso_required: false });

      // Nothing cached the refused policy: members still get in.
      expect((await request(app).get("/api/v1/projects").set(as("member"))).status).toBe(200);
    });
  });
  describe("task list: several filter values, a total, and sorting", () => {
    let listProject: string;
    const day = (n: number) => new Date(Date.UTC(2027, 0, n)).toISOString();

    beforeAll(async () => {
      const proj = await request(app)
        .post("/api/v1/projects")
        .set(as("admin"))
        .send({ name: "Sorting", key: "SRT" });
      listProject = proj.body.data.project.id as string;
      const tasks: Array<[string, string, string, string | null]> = [
        ["a", "LOW", "TODO", day(5)],
        ["b", "URGENT", "IN_PROGRESS", null],
        ["c", "MEDIUM", "DONE", day(2)],
        ["d", "HIGH", "TODO", day(9)],
        ["e", "URGENT", "CANCELED", day(2)],
        ["f", "LOW", "IN_REVIEW", null],
      ];
      for (const [title, priority, status, dueDate] of tasks) {
        const res = await request(app)
          .post("/api/v1/tasks")
          .set(as("member"))
          .send({
            projectId: listProject,
            title,
            priority,
            status,
            ...(dueDate ? { dueDate } : {}),
          });
        expect(res.status).toBe(201);
      }
    });

    /** Every page of a sort, two at a time. */
    const walk = async (query: Record<string, string>) => {
      const titles: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 10; page++) {
        const res = await request(app)
          .get("/api/v1/tasks")
          .query({ projectId: listProject, limit: "2", ...query, ...(cursor ? { cursor } : {}) })
          .set(as("viewer"));
        expect(res.status).toBe(200);
        titles.push(...(res.body.data.items as { title: string }[]).map((t) => t.title));
        if (!res.body.data.pageInfo.hasNextPage) return titles;
        cursor = res.body.data.pageInfo.endCursor as string;
      }
      throw new Error("too many pages");
    };

    it("filters by several values at once", async () => {
      const open = await walk({ status: "TODO,IN_PROGRESS,IN_REVIEW" });
      expect(open.sort()).toEqual(["a", "b", "d", "f"]);
      expect((await walk({ priority: "URGENT,HIGH", status: "TODO" })).sort()).toEqual(["d"]);
      const bad = await request(app)
        .get("/api/v1/tasks")
        .query({ projectId: listProject, status: "TODO,NOPE" })
        .set(as("viewer"));
      expect(bad.status).toBe(422);
    });

    it("counts the whole filtered list when asked", async () => {
      const res = await request(app)
        .get("/api/v1/tasks")
        .query({ projectId: listProject, limit: "2", status: "TODO,DONE", includeTotal: "true" })
        .set(as("viewer"));
      expect(res.body.data.pageInfo.total).toBe(3);
      expect(res.body.data.items).toHaveLength(2);
      const without = await request(app)
        .get("/api/v1/tasks")
        .query({ projectId: listProject })
        .set(as("viewer"));
      expect(without.body.data.pageInfo).not.toHaveProperty("total");
    });

    it("sorts every way across page boundaries", async () => {
      expect(await walk({})).toEqual(["f", "e", "d", "c", "b", "a"]);
      expect(await walk({ sort: "oldest" })).toEqual(["a", "b", "c", "d", "e", "f"]);
      // Equal priorities: newest first.
      expect(await walk({ sort: "priority" })).toEqual(["e", "b", "d", "c", "f", "a"]);
      // Equal dates: oldest first; no date last.
      expect(await walk({ sort: "dueDate" })).toEqual(["c", "e", "a", "d", "b", "f"]);
      expect(await walk({ sort: "updated" })).toEqual(["f", "e", "d", "c", "b", "a"]);
    });

    it("refuses a cursor from another sort", async () => {
      const first = await request(app)
        .get("/api/v1/tasks")
        .query({ projectId: listProject, limit: "2", sort: "priority" })
        .set(as("viewer"));
      const mixed = await request(app)
        .get("/api/v1/tasks")
        .query({
          projectId: listProject,
          sort: "dueDate",
          cursor: first.body.data.pageInfo.endCursor,
        })
        .set(as("viewer"));
      expect(mixed.status).toBe(400);
      expect(mixed.body.code).toBe("INVALID_PAGINATION_CURSOR");
    });
  });
  describe("board order and the board endpoint", () => {
    let boardProject: string;
    const ids: Record<string, string> = {};
    const versions: Record<string, number> = {};

    const column = async (status: string) => {
      const res = await request(app)
        .get("/api/v1/tasks")
        .query({ projectId: boardProject, status, sort: "board" })
        .set(as("viewer"));
      expect(res.status).toBe(200);
      return (res.body.data.items as { title: string }[]).map((t) => t.title);
    };
    const move = async (title: string, body: object) => {
      const res = await request(app)
        .patch(`/api/v1/tasks/${ids[title]}`)
        .set(as("member"))
        .send({ version: versions[title], ...body });
      if (res.status === 200) versions[title] = res.body.data.task.version as number;
      return res;
    };

    beforeAll(async () => {
      const proj = await request(app)
        .post("/api/v1/projects")
        .set(as("admin"))
        .send({ name: "Board", key: "BRD" });
      boardProject = proj.body.data.project.id as string;
      for (const title of ["t1", "t2", "t3", "d1"]) {
        const res = await request(app)
          .post("/api/v1/tasks")
          .set(as("member"))
          .send({
            projectId: boardProject,
            title,
            status: title.startsWith("d") ? "DONE" : "TODO",
          });
        ids[title] = res.body.data.task.id as string;
        versions[title] = res.body.data.task.version as number;
      }
    });

    it("starts newest first, and a card can go between two others", async () => {
      expect(await column("TODO")).toEqual(["t3", "t2", "t1"]);

      expect((await move("t1", { boardPlacement: { above: ids.t3, below: ids.t2 } })).status).toBe(
        200,
      );
      expect(await column("TODO")).toEqual(["t3", "t1", "t2"]);

      // Only one neighbour named: the other is whatever sits next to it.
      expect((await move("t2", { boardPlacement: { below: ids.t3 } })).status).toBe(200);
      expect(await column("TODO")).toEqual(["t2", "t3", "t1"]);
      expect((await move("t2", { boardPlacement: { above: ids.t1 } })).status).toBe(200);
      expect(await column("TODO")).toEqual(["t3", "t1", "t2"]);
    });

    it("moves a card to another column in one write", async () => {
      const res = await move("t3", { status: "DONE", boardPlacement: { above: ids.d1 } });
      expect(res.status).toBe(200);
      expect(res.body.data.task.status).toBe("DONE");
      expect(await column("DONE")).toEqual(["d1", "t3"]);
      expect(await column("TODO")).toEqual(["t1", "t2"]);

      // A status change without a placement lands on top.
      expect((await move("t3", { status: "TODO" })).status).toBe(200);
      expect(await column("TODO")).toEqual(["t3", "t1", "t2"]);
    });

    it("refuses a placement from a stale board", async () => {
      expect(await column("TODO")).toEqual(["t3", "t1", "t2"]);
      // Someone else reordered: t1 is no longer right above t3.
      const res = await move("t2", { boardPlacement: { above: ids.t1, below: ids.t3 } });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("BOARD_ORDER_CHANGED");
      // A neighbour in another column.
      const other = await move("t2", { boardPlacement: { above: ids.d1 } });
      expect(other.status).toBe(409);
      expect(other.body.code).toBe("BOARD_ORDER_CHANGED");
    });

    it("keeps working when neighbours get too close", async () => {
      // Keep putting the last card between the first two: the gap halves each time, past
      // what the decimals can split, so the column has to be renumbered on the way.
      for (let i = 0; i < 60; i++) {
        if (i % 10 === 0) {
          const rlKeys = await redis.keys("rl:*");
          if (rlKeys.length > 0) await redis.del(...rlKeys);
        }
        const [first, second, last] = await column("TODO");
        const res = await move(last!, {
          boardPlacement: { above: ids[first!], below: ids[second!] },
        });
        expect(res.status).toBe(200);
        expect(await column("TODO")).toEqual([first, last, second]);
      }
      // Renumbered: the positions started near -1.8e9 (negated creation times).
      const positions = await withTenantTransaction(tenantId, (client) =>
        client.query<{ pos: string }>(
          "SELECT board_position::text AS pos FROM tasks WHERE project_id = $1 AND status = 'TODO'",
          [boardProject],
        ),
      );
      for (const row of positions.rows) expect(Math.abs(Number(row.pos))).toBeLessThan(1000);
    });

    it("serves the whole board in one request", async () => {
      const res = await request(app)
        .get("/api/v1/tasks/board")
        .query({ projectId: boardProject, limit: "2" })
        .set(as("viewer"));
      expect(res.status).toBe(200);
      const columns = res.body.data.columns as Array<{
        status: string;
        items: { title: string }[];
        pageInfo: { total: number; hasNextPage: boolean; endCursor: string | null };
      }>;
      expect(columns.map((c) => c.status)).toEqual([
        "BACKLOG",
        "TODO",
        "IN_PROGRESS",
        "IN_REVIEW",
        "DONE",
        "CANCELED",
      ]);
      const todo = columns.find((c) => c.status === "TODO")!;
      expect(todo.pageInfo.total).toBe(3);
      expect(todo.items).toHaveLength(2);
      expect(todo.pageInfo.hasNextPage).toBe(true);

      const rest = await request(app)
        .get("/api/v1/tasks")
        .query({
          projectId: boardProject,
          status: "TODO",
          sort: "board",
          cursor: todo.pageInfo.endCursor,
        })
        .set(as("viewer"));
      expect(rest.body.data.items).toHaveLength(1);
      expect(
        [...todo.items, ...rest.body.data.items].map((t: { title: string }) => t.title),
      ).toEqual(await column("TODO"));

      const missing = await request(app)
        .get("/api/v1/tasks/board")
        .query({ projectId: uuidv7() })
        .set(as("viewer"));
      expect(missing.status).toBe(404);
    });
  });
  describe("relations", () => {
    it("carry the task at the other end", async () => {
      const make = async (title: string) =>
        (await request(app).post("/api/v1/tasks").set(as("member")).send({ projectId, title })).body
          .data.task as { id: string; number: number };
      const a = await make("Relation A");
      const b = await make("Relation B");
      const link = await request(app)
        .post(`/api/v1/tasks/${a.id}/relations`)
        .set(as("member"))
        .send({ targetTaskId: b.id, relationType: "BLOCKS" });
      expect(link.status).toBe(201);

      const fromA = await request(app).get(`/api/v1/tasks/${a.id}/relations`).set(as("viewer"));
      expect(fromA.body.data.relations[0].otherTask).toEqual({
        id: b.id,
        number: b.number,
        title: "Relation B",
        status: "TODO",
        projectId,
        projectKey: "GAP",
      });
      const fromB = await request(app).get(`/api/v1/tasks/${b.id}/relations`).set(as("viewer"));
      expect(fromB.body.data.relations[0].otherTask).toMatchObject({
        id: a.id,
        title: "Relation A",
      });
    });
  });
  describe("trash", () => {
    it("names each item's project and task key, and pages", async () => {
      const proj = await request(app)
        .post("/api/v1/projects")
        .set(as("admin"))
        .send({ name: "Trash Paging", key: "TRP" });
      const pid = proj.body.data.project.id as string;
      const parent = await request(app)
        .post("/api/v1/tasks")
        .set(as("member"))
        .send({ projectId: pid, title: "Parent" });
      const parentId = parent.body.data.task.id as string;
      const child = await request(app)
        .post("/api/v1/tasks")
        .set(as("member"))
        .send({ projectId: pid, title: "Child", parentTaskId: parentId, issueType: "SUBTASK" });
      expect(child.status).toBe(201);
      const childId = child.body.data.task.id as string;
      expect((await request(app).delete(`/api/v1/tasks/${childId}`).set(as("admin"))).status).toBe(
        204,
      );
      expect((await request(app).delete(`/api/v1/tasks/${parentId}`).set(as("admin"))).status).toBe(
        204,
      );
      expect((await request(app).delete(`/api/v1/projects/${pid}`).set(as("admin"))).status).toBe(
        204,
      );

      const seen: Array<Record<string, unknown>> = [];
      let cursor: string | undefined;
      for (let page = 0; page < 20; page++) {
        const res = await request(app)
          .get("/api/v1/trash")
          .query({ limit: "1", ...(cursor ? { cursor } : {}) })
          .set(as("admin"));
        expect(res.status).toBe(200);
        seen.push(...(res.body.data.items as Array<Record<string, unknown>>));
        if (!res.body.data.pageInfo.hasNextPage) break;
        cursor = res.body.data.pageInfo.endCursor as string;
      }
      expect(new Set(seen.map((i) => i.id)).size).toBe(seen.length);
      const byId = new Map(seen.map((i) => [i.id, i]));
      expect(byId.get(pid)).toMatchObject({
        entityType: "PROJECT",
        projectKey: "TRP",
        projectName: "Trash Paging",
        taskNumber: null,
        parentTaskId: null,
      });
      expect(byId.get(childId)).toMatchObject({
        entityType: "TASK",
        projectKey: "TRP",
        projectName: "Trash Paging",
        taskNumber: child.body.data.task.number,
        parentTaskId: parentId,
      });
      // Newest deletion first.
      const order = seen.map((i) => i.id);
      expect(order.indexOf(pid)).toBeLessThan(order.indexOf(parentId));
      expect(order.indexOf(parentId)).toBeLessThan(order.indexOf(childId));

      const bad = await request(app)
        .get("/api/v1/trash")
        .query({ cursor: "nope" })
        .set(as("admin"));
      expect(bad.status).toBe(400);
    });
  });
  describe("audit log", () => {
    it("lists the trail for admins, newest first, with filters and pages", async () => {
      const proj = await request(app)
        .post("/api/v1/projects")
        .set(as("admin"))
        .send({ name: "Audited", key: "AUD" });
      const pid = proj.body.data.project.id as string;
      await request(app)
        .patch(`/api/v1/projects/${pid}`)
        .set(as("admin"))
        .send({ name: "Audited 2" });
      // Audit rows are written through the outbox: wait for both.
      const list = (query: Record<string, string>, who: "admin" | "member" = "admin") =>
        request(app).get(`/api/v1/tenants/${tenantId}/audit-logs`).query(query).set(as(who));
      for (let i = 0; i < 50; i++) {
        const res = await list({ resourceId: pid });
        if ((res.body.data.items as unknown[]).length >= 2) break;
        await new Promise((r) => setTimeout(r, 100));
      }

      const forProject = await list({ resourceId: pid });
      expect(forProject.status).toBe(200);
      const items = forProject.body.data.items as Array<Record<string, unknown>>;
      expect(items.map((i) => i.action)).toEqual(["project.updated", "project.created"]);
      expect(items[0]).toMatchObject({
        resourceType: "project",
        resourceId: pid,
        actor: { id: people.admin.id, fullName: "Gaps admin" },
      });
      expect(items[0]).not.toHaveProperty("currentHash");
      expect(items[0]).not.toHaveProperty("current_hash");

      const prefix = await list({ action: "project.", resourceId: pid, limit: "1" });
      expect(prefix.body.data.items).toHaveLength(1);
      expect(prefix.body.data.pageInfo.hasNextPage).toBe(true);
      const next = await list({
        action: "project.",
        resourceId: pid,
        limit: "1",
        cursor: prefix.body.data.pageInfo.endCursor as string,
      });
      expect((next.body.data.items as Array<{ action: string }>)[0]!.action).toBe(
        "project.created",
      );

      expect(
        (await list({ action: "project.created", resourceId: pid })).body.data.items,
      ).toHaveLength(1);
      expect(
        (await list({ actorId: people.viewer.id, resourceId: pid })).body.data.items,
      ).toHaveLength(0);
      expect((await list({}, "member")).status).toBe(403);
    });
  });
});
