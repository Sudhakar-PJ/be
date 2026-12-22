import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { pool } from "../../src/config/database";
import { redis } from "../../src/config/redis";
import { notificationWorker } from "../../src/jobs/worker";
import { generateTotpCode } from "../../src/lib/totp";
import { emailService } from "../../src/services/email.service";
import { outboxRelayService } from "../../src/services/outbox-relay.service";
import { allDocumentedRoutes, checkedRoutes, expectDocumented } from "../helpers/contract";

/**
 * The OpenAPI document's success bodies are true: every documented route is called for real
 * and its answer parsed with the document's strict schema (no missing or extra fields).
 * Each `it` builds on the one before, in the order a real client would go.
 */

/** Checked in other files, which have what these routes need (a mock identity provider). */
const CHECKED_ELSEWHERE = new Set([
  "GET /auth/oidc/{provider}", // sprint2b-oidc.test.ts
  "GET /auth/oidc/{provider}/callback", // sprint2b-oidc.test.ts
]);

const password = "StrongPassword123!";
const stamp = Date.now();
const email = (who: string) => `contract_${who}_${stamp}@example.com`;

/** The newest emailed link's token for this template and address. */
async function emailedToken(template: string, to: string): Promise<string> {
  const start = Date.now();
  while (Date.now() - start < 8000) {
    await outboxRelayService.processBatch();
    const mails = emailService
      .getSentEmails()
      .filter((e) => e.template === template && e.to === to);
    const last = mails[mails.length - 1];
    const match = last?.text.match(/(?:token=|\/invitations\/)([A-Za-z0-9_\-.%]+)/);
    if (match) return decodeURIComponent(match[1]!);
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`No ${template} email to ${to}`);
}

const refreshCookie = (res: request.Response): string => {
  const cookies = ([] as string[]).concat(res.headers["set-cookie"] ?? []);
  const cookie = cookies.find((c) => c.startsWith("refreshToken="));
  if (!cookie) throw new Error("No refresh cookie");
  return cookie.split(";")[0]!;
};

describe("Documented success bodies", { timeout: 60000 }, () => {
  const users: Record<string, { id: string; token: string }> = {};
  let tenantId: string;
  const bearer = (who: string) => ({ Authorization: `Bearer ${users[who]!.token}` });
  const inTenant = (who: string) => ({ ...bearer(who), "X-Tenant-ID": tenantId });

  beforeAll(async () => {
    if (notificationWorker.isPaused()) notificationWorker.resume();
    for (const who of ["owner", "admin", "member"]) {
      const res = await request(app)
        .post("/api/v1/auth/signup")
        .send({ email: email(who), password, fullName: `Contract ${who}` });
      expectDocumented("POST /auth/signup", res);
      users[who] = { id: res.body.data.user.id, token: res.body.data.accessToken };
    }
    // Accepting an invitation needs a verified address (checked for real in the next test).
    await pool.query("UPDATE users SET is_verified = TRUE WHERE id = ANY($1::uuid[])", [
      Object.values(users).map((u) => u.id),
    ]);
  });

  beforeEach(async () => {
    const rlKeys = await redis.keys("rl:*");
    if (rlKeys.length > 0) await redis.del(...rlKeys);
  });

  afterAll(async () => {
    if (tenantId) await pool.query("DELETE FROM tenants WHERE id = $1", [tenantId]);
    await pool.query("DELETE FROM users WHERE email LIKE $1", [
      `contract\\_%\\_${stamp}@example.com`,
    ]);
    await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [
      Object.values(users).map((u) => u.id),
    ]);
  });

  it("health and keys", async () => {
    for (const path of ["/health", "/health/live", "/health/ready", "/ready"]) {
      expectDocumented(`GET ${path}`, await request(app).get(`/api/v1${path}`));
    }
    expectDocumented(
      "GET /.well-known/jwks.json",
      await request(app).get("/.well-known/jwks.json"),
    );
    expectDocumented("GET /openapi.json", await request(app).get("/openapi.json"));
    expectDocumented("GET /auth/oidc", await request(app).get("/api/v1/auth/oidc"));
  });

  it("verifying, signing in, refreshing, resetting the password", async () => {
    const who = email("solo");
    const signup = await request(app)
      .post("/api/v1/auth/signup")
      .send({ email: who, password, fullName: "Contract Solo" });
    expectDocumented("POST /auth/signup", signup);

    const verifyToken = await emailedToken("email-verification", who);
    expectDocumented(
      "POST /auth/verify-email",
      await request(app).post("/api/v1/auth/verify-email").send({ token: verifyToken }),
    );

    // Already verified: still the same answer, so addresses can't be probed.
    expectDocumented(
      "POST /auth/resend-verification",
      await request(app).post("/api/v1/auth/resend-verification").send({ email: who }),
    );
    const login = await request(app).post("/api/v1/auth/login").send({ email: who, password });
    expectDocumented("POST /auth/login", login);
    const refreshed = await request(app)
      .post("/api/v1/auth/refresh")
      .set("Cookie", refreshCookie(login));
    expectDocumented("POST /auth/refresh", refreshed);

    expectDocumented(
      "POST /auth/forgot-password",
      await request(app).post("/api/v1/auth/forgot-password").send({ email: who }),
    );
    const resetToken = await emailedToken("password-reset", who);
    expectDocumented(
      "POST /auth/reset-password",
      await request(app)
        .post("/api/v1/auth/reset-password")
        .send({ token: resetToken, newPassword: "AnotherStrong456!" }),
    );

    const again = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: who, password: "AnotherStrong456!" });
    expectDocumented(
      "POST /auth/logout",
      await request(app).post("/api/v1/auth/logout").set("Cookie", refreshCookie(again)),
    );
  });

  it("the account: profile, email, password, sessions, security log", async () => {
    const who = email("account");
    const signup = await request(app)
      .post("/api/v1/auth/signup")
      .send({ email: who, password, fullName: "Contract Account" });
    let token = signup.body.data.accessToken as string;
    const auth = () => ({ Authorization: `Bearer ${token}` });

    expectDocumented("GET /users/me", await request(app).get("/api/v1/users/me").set(auth()));
    expectDocumented(
      "PATCH /users/me",
      await request(app).patch("/api/v1/users/me").set(auth()).send({ fullName: "Renamed" }),
    );

    const newEmail = email("account-new");
    expectDocumented(
      "POST /users/me/email",
      await request(app)
        .post("/api/v1/users/me/email")
        .set(auth())
        .send({ newEmail, currentPassword: password }),
    );
    const changeToken = await emailedToken("email-change-confirm", newEmail);
    expectDocumented(
      "POST /auth/email-change/confirm",
      await request(app).post("/api/v1/auth/email-change/confirm").send({ token: changeToken }),
    );

    // Confirming revoked the old access token: sign in at the new address.
    const login = await request(app).post("/api/v1/auth/login").send({ email: newEmail, password });
    token = login.body.data.accessToken as string;
    const changed = await request(app)
      .post("/api/v1/users/me/change-password")
      .set(auth())
      .send({ currentPassword: password, newPassword: "AnotherStrong456!" });
    expectDocumented("POST /users/me/change-password", changed);
    token = changed.body.data.accessToken as string;

    // Two more sessions: sign one out by id, then the rest.
    for (let i = 0; i < 2; i++) {
      await request(app)
        .post("/api/v1/auth/login")
        .send({ email: newEmail, password: "AnotherStrong456!" });
    }
    const sessions = await request(app).get("/api/v1/users/me/sessions").set(auth());
    expectDocumented("GET /users/me/sessions", sessions);
    const other = (sessions.body.data.sessions as { id: string; current: boolean }[]).find(
      (s) => !s.current,
    )!;
    expectDocumented(
      "DELETE /users/me/sessions/{id}",
      await request(app).delete(`/api/v1/users/me/sessions/${other.id}`).set(auth()),
    );
    expectDocumented(
      "DELETE /users/me/sessions/other",
      await request(app).delete("/api/v1/users/me/sessions/other").set(auth()),
    );
    expectDocumented(
      "GET /users/me/security-events",
      await request(app).get("/api/v1/users/me/security-events").set(auth()),
    );

    expectDocumented(
      "POST /users/me/anonymize",
      await request(app)
        .post("/api/v1/users/me/anonymize")
        .set(auth())
        .send({ currentPassword: "AnotherStrong456!" }),
    );
  });

  it("two-step sign-in", async () => {
    const who = email("mfa");
    const signup = await request(app)
      .post("/api/v1/auth/signup")
      .send({ email: who, password, fullName: "Contract MFA" });
    const auth = { Authorization: `Bearer ${signup.body.data.accessToken as string}` };

    const setup = await request(app)
      .post("/api/v1/auth/mfa/totp/setup")
      .set(auth)
      .send({ currentPassword: password });
    expectDocumented("POST /auth/mfa/totp/setup", setup);
    const secret = setup.body.data.secret as string;
    expectDocumented(
      "POST /auth/mfa/totp/enable",
      await request(app)
        .post("/api/v1/auth/mfa/totp/enable")
        .set(auth)
        .send({ currentPassword: password, code: generateTotpCode(secret) }),
    );
    expectDocumented(
      "POST /auth/mfa/backup-codes/generate",
      await request(app)
        .post("/api/v1/auth/mfa/backup-codes/generate")
        .set(auth)
        .send({ currentPassword: password }),
    );

    const login = await request(app).post("/api/v1/auth/login").send({ email: who, password });
    expectDocumented("POST /auth/login", login);
    expect(login.body.data.mfaRequired).toBe(true);
    const verified = await request(app)
      .post("/api/v1/auth/mfa/verify")
      .send({
        mfaToken: login.body.data.mfaToken,
        totpCode: generateTotpCode(secret, Date.now() + 30_000),
      });
    expectDocumented("POST /auth/mfa/verify", verified);

    expectDocumented(
      "POST /auth/mfa/totp/disable",
      await request(app)
        .post("/api/v1/auth/mfa/totp/disable")
        .set({ Authorization: `Bearer ${verified.body.data.accessToken as string}` })
        .send({ password, code: generateTotpCode(secret, Date.now() - 30_000) }),
    );
  });

  it("the workspace, invitations and members", async () => {
    const created = await request(app)
      .post("/api/v1/tenants")
      .set(bearer("owner"))
      .send({ name: "Contract Co", slug: `contract-co-${stamp}` });
    expectDocumented("POST /tenants", created);
    tenantId = created.body.data.tenant.id as string;
    const base = `/api/v1/tenants/${tenantId}`;

    expectDocumented(
      "GET /tenants",
      await request(app).get("/api/v1/tenants").set(bearer("owner")),
    );
    expectDocumented("GET /tenants/{id}", await request(app).get(base).set(bearer("owner")));
    expectDocumented(
      "PATCH /tenants/{id}",
      await request(app).patch(base).set(bearer("owner")).send({ name: "Contract Company" }),
    );

    // Invite the admin and the member; they accept.
    for (const [who, role] of [
      ["admin", "ADMIN"],
      ["member", "MEMBER"],
    ] as const) {
      const invited = await request(app)
        .post(`${base}/invitations`)
        .set(bearer("owner"))
        .send({ email: email(who), role });
      expectDocumented("POST /tenants/{id}/invitations", invited);
      const token = await emailedToken("workspace-invitation", email(who));
      expectDocumented(
        "GET /invitations/{token}",
        await request(app).get(`/api/v1/invitations/${token}`),
      );
      expectDocumented(
        "POST /invitations/{token}/accept",
        await request(app).post(`/api/v1/invitations/${token}/accept`).set(bearer(who)),
      );
    }

    // One left pending: listed, sent again, withdrawn.
    const pending = await request(app)
      .post(`${base}/invitations`)
      .set(bearer("owner"))
      .send({ email: email("pending"), role: "VIEWER" });
    const inviteId = pending.body.data.invitation.id as string;
    expectDocumented(
      "GET /tenants/{id}/invitations",
      await request(app).get(`${base}/invitations`).set(bearer("owner")),
    );
    expectDocumented(
      "POST /tenants/{id}/invitations/{inviteId}/resend",
      await request(app).post(`${base}/invitations/${inviteId}/resend`).set(bearer("owner")),
    );
    expectDocumented(
      "DELETE /tenants/{id}/invitations/{inviteId}",
      await request(app).delete(`${base}/invitations/${inviteId}`).set(bearer("owner")),
    );

    expectDocumented(
      "GET /tenants/{id}/members",
      await request(app).get(`${base}/members`).set(bearer("owner")),
    );
    expectDocumented(
      "PATCH /tenants/{id}/members/{userId}",
      await request(app)
        .patch(`${base}/members/${users.member!.id}`)
        .set(bearer("owner"))
        .send({ role: "VIEWER" }),
    );
    expectDocumented(
      "PATCH /tenants/{id}/security",
      await request(app)
        .patch(`${base}/security`)
        .set(bearer("owner"))
        .send({ membersCanCreateTokens: true }),
    );
    expectDocumented(
      "GET /tenants/{id}/audit-logs",
      await request(app).get(`${base}/audit-logs`).set(bearer("owner")),
    );
  });

  let projectId: string;
  let taskId: string;
  let otherTaskId: string;

  it("projects", async () => {
    const created = await request(app)
      .post("/api/v1/projects")
      .set(inTenant("admin"))
      .send({ name: "Contract Project", key: "CON" });
    expectDocumented("POST /projects", created);
    projectId = created.body.data.project.id as string;
    const base = `/api/v1/projects/${projectId}`;

    expectDocumented(
      "GET /projects",
      await request(app).get("/api/v1/projects").set(inTenant("admin")),
    );
    expectDocumented("GET /projects/{id}", await request(app).get(base).set(inTenant("admin")));
    expectDocumented(
      "PATCH /projects/{id}",
      await request(app).patch(base).set(inTenant("admin")).send({ name: "Contract Project 2" }),
    );
    expectDocumented(
      "POST /projects/{id}/archive",
      await request(app).post(`${base}/archive`).set(inTenant("admin")),
    );
    expectDocumented(
      "POST /projects/{id}/unarchive",
      await request(app).post(`${base}/unarchive`).set(inTenant("admin")),
    );
    expectDocumented(
      "POST /projects/{id}/members",
      await request(app)
        .post(`${base}/members`)
        .set(inTenant("admin"))
        .send({ userId: users.member!.id, role: "VIEWER" }),
    );
    expectDocumented(
      "GET /projects/{id}/members",
      await request(app).get(`${base}/members`).set(inTenant("admin")),
    );
    expectDocumented(
      "DELETE /projects/{id}/members/{userId}",
      await request(app).delete(`${base}/members/${users.member!.id}`).set(inTenant("admin")),
    );
  });

  it("tasks, relations and custom fields", async () => {
    const field = await request(app)
      .post("/api/v1/custom-fields")
      .set(inTenant("admin"))
      .send({ name: "Tier", fieldKey: "tier", fieldType: "DROPDOWN", options: ["a", "b"] });
    expectDocumented("POST /custom-fields", field);
    const fieldId = field.body.data.customField.id as string;
    expectDocumented(
      "GET /custom-fields",
      await request(app).get("/api/v1/custom-fields").set(inTenant("admin")),
    );
    expectDocumented(
      "PATCH /custom-fields/{id}",
      await request(app)
        .patch(`/api/v1/custom-fields/${fieldId}`)
        .set(inTenant("admin"))
        .send({ name: "Customer tier" }),
    );

    const task = await request(app)
      .post("/api/v1/tasks")
      .set(inTenant("admin"))
      .send({ projectId, title: "Contract task", customFields: { tier: "a" } });
    expectDocumented("POST /tasks", task);
    taskId = task.body.data.task.id as string;
    const other = await request(app)
      .post("/api/v1/tasks")
      .set(inTenant("admin"))
      .send({ projectId, title: "Its subtask", parentTaskId: taskId });
    otherTaskId = other.body.data.task.id as string;

    expectDocumented(
      "GET /tasks",
      await request(app)
        .get("/api/v1/tasks")
        .query({ projectId, includeTotal: "true" })
        .set(inTenant("admin")),
    );
    expectDocumented(
      "GET /tasks/board",
      await request(app).get("/api/v1/tasks/board").query({ projectId }).set(inTenant("admin")),
    );
    expectDocumented(
      "GET /tasks/{id}",
      await request(app).get(`/api/v1/tasks/${taskId}`).set(inTenant("admin")),
    );
    expectDocumented(
      "PATCH /tasks/{id}",
      await request(app)
        .patch(`/api/v1/tasks/${taskId}`)
        .set(inTenant("admin"))
        .send({ version: 1, status: "IN_PROGRESS" }),
    );
    expectDocumented(
      "GET /tasks/{id}/subtasks",
      await request(app).get(`/api/v1/tasks/${taskId}/subtasks`).set(inTenant("admin")),
    );
    expectDocumented(
      "GET /tasks/{id}/activity",
      await request(app).get(`/api/v1/tasks/${taskId}/activity`).set(inTenant("admin")),
    );

    const relation = await request(app)
      .post(`/api/v1/tasks/${taskId}/relations`)
      .set(inTenant("admin"))
      .send({ targetTaskId: otherTaskId, relationType: "BLOCKS" });
    expectDocumented("POST /tasks/{id}/relations", relation);
    expectDocumented(
      "GET /tasks/{id}/relations",
      await request(app).get(`/api/v1/tasks/${taskId}/relations`).set(inTenant("admin")),
    );
    expectDocumented(
      "DELETE /tasks/{id}/relations/{relationId}",
      await request(app)
        .delete(`/api/v1/tasks/${taskId}/relations/${relation.body.data.relation.id as string}`)
        .set(inTenant("admin")),
    );

    // The field is still in use by the task's value; delete the task first, then the field.
    expectDocumented(
      "DELETE /tasks/{id}",
      await request(app).delete(`/api/v1/tasks/${otherTaskId}`).set(inTenant("admin")),
    );
    expectDocumented(
      "DELETE /custom-fields/{id}",
      await request(app).delete(`/api/v1/custom-fields/${fieldId}`).set(inTenant("admin")),
    );
  });

  it("trash and export", async () => {
    const trash = await request(app).get("/api/v1/trash").set(inTenant("admin"));
    expectDocumented("GET /trash", trash);
    expectDocumented(
      "POST /trash/{id}/restore",
      await request(app).post(`/api/v1/trash/${otherTaskId}/restore`).set(inTenant("admin")),
    );
    expectDocumented(
      "POST /tenants/{id}/export",
      await request(app).post(`/api/v1/tenants/${tenantId}/export`).set(bearer("owner")),
    );
  });

  it("tokens and webhooks", async () => {
    const pat = await request(app)
      .post("/api/v1/pats")
      .set(inTenant("admin"))
      .send({ name: "Contract token", scopes: ["tasks:read"] });
    expectDocumented("POST /pats", pat);
    const patId = pat.body.data.pat.id as string;
    expectDocumented("GET /pats", await request(app).get("/api/v1/pats").set(inTenant("admin")));
    expectDocumented(
      "GET /pats/{id}",
      await request(app).get(`/api/v1/pats/${patId}`).set(inTenant("admin")),
    );
    expectDocumented(
      "DELETE /pats/{id}",
      await request(app).delete(`/api/v1/pats/${patId}`).set(inTenant("admin")),
    );

    const hook = await request(app)
      .post("/api/v1/webhooks")
      .set(inTenant("admin"))
      .send({ url: "https://example.com/contract-hook", events: ["task.created"] });
    expectDocumented("POST /webhooks", hook);
    const hookId = hook.body.data.subscription.id as string;
    const base = `/api/v1/webhooks/${hookId}`;
    expectDocumented(
      "GET /webhooks",
      await request(app).get("/api/v1/webhooks").set(inTenant("admin")),
    );
    expectDocumented("GET /webhooks/{id}", await request(app).get(base).set(inTenant("admin")));
    expectDocumented(
      "PATCH /webhooks/{id}",
      await request(app).patch(base).set(inTenant("admin")).send({ isActive: false }),
    );
    expectDocumented(
      "POST /webhooks/{id}/rotate-secret",
      await request(app).post(`${base}/rotate-secret`).set(inTenant("admin")),
    );
    expectDocumented(
      "GET /webhooks/{id}/deliveries",
      await request(app).get(`${base}/deliveries`).set(inTenant("admin")),
    );
    expectDocumented(
      "DELETE /webhooks/{id}",
      await request(app).delete(base).set(inTenant("admin")),
    );
  });

  it("leaving, ownership, and deleting a project", async () => {
    const base = `/api/v1/tenants/${tenantId}`;
    expectDocumented(
      "DELETE /tenants/{id}/members/{userId}",
      await request(app).delete(`${base}/members/${users.member!.id}`).set(bearer("member")),
    );
    expectDocumented(
      "POST /tenants/{id}/transfer-ownership",
      await request(app)
        .post(`${base}/transfer-ownership`)
        .set(bearer("owner"))
        .send({ newOwnerId: users.admin!.id }),
    );
    expectDocumented(
      "DELETE /projects/{id}",
      await request(app).delete(`/api/v1/projects/${projectId}`).set(inTenant("admin")),
    );
  });

  it("covered every documented route", () => {
    const missed = allDocumentedRoutes().filter(
      (r) => !checkedRoutes.has(r) && !CHECKED_ELSEWHERE.has(r),
    );
    expect(missed).toEqual([]);
  });
});
