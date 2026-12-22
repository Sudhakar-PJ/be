import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { pool } from "../../src/config/database";
import { redis } from "../../src/config/redis";
import { signAccessToken, verifyAccessToken } from "../../src/lib/crypto";
import { generateTotpCode } from "../../src/lib/totp";

const password = "StrongPassword123!";

async function signup(email: string): Promise<{ id: string; accessToken: string }> {
  const res = await request(app)
    .post("/api/v1/auth/signup")
    .send({ email, password, fullName: "Account Gaps" });
  expect(res.status).toBe(201);
  return { id: res.body.data.user.id as string, accessToken: res.body.data.accessToken as string };
}

async function login(email: string, userAgent: string): Promise<string> {
  const res = await request(app)
    .post("/api/v1/auth/login")
    .set("User-Agent", userAgent)
    .send({ email, password });
  expect(res.status).toBe(200);
  return res.body.data.accessToken as string;
}

const me = (accessToken: string) =>
  request(app).get("/api/v1/users/me").set("Authorization", `Bearer ${accessToken}`);

/** Turns TOTP on through the API and returns the secret. */
async function enableTotp(accessToken: string, currentPassword?: string): Promise<string> {
  const body = currentPassword ? { currentPassword } : {};
  const setup = await request(app)
    .post("/api/v1/auth/mfa/totp/setup")
    .set("Authorization", `Bearer ${accessToken}`)
    .send(body);
  expect(setup.status).toBe(200);
  const secret = setup.body.data.secret as string;
  const enable = await request(app)
    .post("/api/v1/auth/mfa/totp/enable")
    .set("Authorization", `Bearer ${accessToken}`)
    .send({ ...body, code: generateTotpCode(secret) });
  expect(enable.status).toBe(200);
  return secret;
}

/** A six-digit code no nearby time step accepts. */
function wrongCode(secret: string): string {
  const valid = new Set(
    [-60_000, -30_000, 0, 30_000, 60_000].map((d) => generateTotpCode(secret, Date.now() + d)),
  );
  return ["000000", "111111", "222222", "333333", "444444", "555555"].find((c) => !valid.has(c))!;
}

describe("Account security gaps", { timeout: 30000 }, () => {
  const stamp = Date.now();
  const userIds: string[] = [];

  beforeEach(async () => {
    const rlKeys = await redis.keys("rl:*");
    if (rlKeys.length > 0) await redis.del(...rlKeys);
  });

  afterAll(async () => {
    await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [userIds]);
  });

  describe("signing out a session denies its access token at once", () => {
    const email = `gaps_sessions_${stamp}@example.com`;

    beforeAll(async () => {
      userIds.push((await signup(email)).id);
    });

    it("DELETE /users/me/sessions/:id kills that device's access token, not the caller's", async () => {
      const laptop = await login(email, "Laptop/1.0");
      const phone = await login(email, "Phone/1.0");
      expect((await me(phone)).status).toBe(200);

      const phoneSid = verifyAccessToken(phone).sid;
      const { rows } = await pool.query<{ id: string }>(
        "SELECT id FROM sessions WHERE family_id = $1 AND is_revoked = FALSE",
        [phoneSid],
      );
      const phoneSessionId = rows[0]!.id;

      const revoke = await request(app)
        .delete(`/api/v1/users/me/sessions/${phoneSessionId}`)
        .set("Authorization", `Bearer ${laptop}`);
      expect(revoke.status).toBe(204);

      const denied = await me(phone);
      expect(denied.status).toBe(401);
      expect(denied.body.code).toBe("TOKEN_REVOKED");
      expect((await me(laptop)).status).toBe(200);

      // A second sign-out of the same session is a 404, and changes nothing for the caller.
      const again = await request(app)
        .delete(`/api/v1/users/me/sessions/${phoneSessionId}`)
        .set("Authorization", `Bearer ${laptop}`);
      expect(again.status).toBe(404);
      expect(again.body.code).toBe("SESSION_NOT_FOUND");
      expect((await me(laptop)).status).toBe(200);
    });

    it("a later sign-in on the same device gets a new session that works", async () => {
      const fresh = await login(email, "Phone/1.0");
      expect((await me(fresh)).status).toBe(200);
    });

    it("signing out everywhere else denies the other sessions' access tokens too", async () => {
      const keep = await login(email, "Desk/1.0");
      const other = await login(email, "Tablet/1.0");
      expect((await me(other)).status).toBe(200);

      const res = await request(app)
        .delete("/api/v1/users/me/sessions/other")
        .set("Authorization", `Bearer ${keep}`);
      expect(res.status).toBe(200);
      expect(res.body.data.revokedCount).toBeGreaterThanOrEqual(1);

      const denied = await me(other);
      expect(denied.status).toBe(401);
      expect(denied.body.code).toBe("TOKEN_REVOKED");
      expect((await me(keep)).status).toBe(200);
    });
  });

  describe("turning two-step verification off", () => {
    it("password accounts: needs the password (REAUTH_REQUIRED without, 401 when wrong)", async () => {
      const email = `gaps_mfa_pw_${stamp}@example.com`;
      const user = await signup(email);
      userIds.push(user.id);
      const secret = await enableTotp(user.accessToken, password);

      const disable = (body: object) =>
        request(app)
          .post("/api/v1/auth/mfa/totp/disable")
          .set("Authorization", `Bearer ${user.accessToken}`)
          .send(body);

      const missing = await disable({ code: generateTotpCode(secret) });
      expect(missing.status).toBe(403);
      expect(missing.body.code).toBe("REAUTH_REQUIRED");

      const wrong = await disable({ password: "not-it", code: generateTotpCode(secret) });
      expect(wrong.status).toBe(401);
      expect(wrong.body.code).toBe("INVALID_CREDENTIALS");

      // The current step's code went on turning it on (replay-protected): use the next one.
      const ok = await disable({ password, code: generateTotpCode(secret, Date.now() + 30_000) });
      expect(ok.status).toBe(200);
      expect((await me(user.accessToken)).body.data.user.mfaEnabled).toBe(false);
    });

    it("SSO-only accounts: a recent sign-in counts instead of a password", async () => {
      const email = `gaps_mfa_sso_${stamp}@example.com`;
      const user = await signup(email);
      userIds.push(user.id);
      await pool.query("UPDATE users SET password_hash = NULL WHERE id = $1", [user.id]);

      const ssoToken = (authTime: number) =>
        signAccessToken({ sub: user.id, email, authMethod: "oidc", mfa: true, authTime });
      const recent = ssoToken(Date.now());
      const stale = ssoToken(Date.now() - 20 * 60 * 1000);

      const secret = await enableTotp(recent);

      const tooOld = await request(app)
        .post("/api/v1/auth/mfa/totp/disable")
        .set("Authorization", `Bearer ${stale}`)
        .send({ code: generateTotpCode(secret) });
      expect(tooOld.status).toBe(403);
      expect(tooOld.body.code).toBe("REAUTH_REQUIRED");
      expect((await me(recent)).body.data.user.mfaEnabled).toBe(true);

      // The code is still checked.
      const badCode = await request(app)
        .post("/api/v1/auth/mfa/totp/disable")
        .set("Authorization", `Bearer ${recent}`)
        .send({ code: wrongCode(secret) });
      expect(badCode.status).toBe(401);
      expect(badCode.body.code).toBe("INVALID_MFA_CODE");

      const ok = await request(app)
        .post("/api/v1/auth/mfa/totp/disable")
        .set("Authorization", `Bearer ${recent}`)
        .send({ code: generateTotpCode(secret, Date.now() + 30_000) });
      expect(ok.status).toBe(200);
      const after = (await me(recent)).body.data.user;
      expect(after).toMatchObject({ mfaEnabled: false, backupCodesRemaining: null });
    });
  });

  describe("GET /users/me: backup codes left and pending email", () => {
    const email = `gaps_me_${stamp}@example.com`;
    let token: string;
    let userId: string;

    beforeAll(async () => {
      const user = await signup(email);
      userId = user.id;
      token = user.accessToken;
      userIds.push(userId);
    });

    it("counts unused backup codes while two-step verification is on, null when off", async () => {
      expect((await me(token)).body.data.user).toMatchObject({
        mfaEnabled: false,
        backupCodesRemaining: null,
        pendingEmail: null,
      });

      const secret = await enableTotp(token, password);
      expect((await me(token)).body.data.user.backupCodesRemaining).toBe(0);

      const gen = await request(app)
        .post("/api/v1/auth/mfa/backup-codes/generate")
        .set("Authorization", `Bearer ${token}`)
        .send({ currentPassword: password });
      expect(gen.status).toBe(200);
      const codes = gen.body.data.backupCodes as string[];
      expect((await me(token)).body.data.user.backupCodesRemaining).toBe(codes.length);

      // Spend one at sign-in.
      const pwStep = await request(app).post("/api/v1/auth/login").send({ email, password });
      const verify = await request(app)
        .post("/api/v1/auth/mfa/verify")
        .send({ mfaToken: pwStep.body.data.mfaToken as string, backupCode: codes[0] });
      expect(verify.status).toBe(200);
      token = verify.body.data.accessToken as string;
      expect((await me(token)).body.data.user.backupCodesRemaining).toBe(codes.length - 1);

      // Refresh returns the same profile shape.
      const refreshCookie = (verify.headers["set-cookie"] as unknown as string[])
        .find((c) => c.startsWith("refreshToken="))!
        .split(";")[0]!;
      const refreshed = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", refreshCookie)
        .send({});
      expect(refreshed.status).toBe(200);
      expect(refreshed.body.data.user.backupCodesRemaining).toBe(codes.length - 1);
      token = refreshed.body.data.accessToken as string;

      const off = await request(app)
        .post("/api/v1/auth/mfa/totp/disable")
        .set("Authorization", `Bearer ${token}`)
        .send({ password, code: generateTotpCode(secret, Date.now() + 30_000) });
      expect(off.status).toBe(200);
      expect((await me(token)).body.data.user.backupCodesRemaining).toBeNull();
    });

    it("shows the pending address until the link expires or is replaced", async () => {
      const first = `gaps_me_new1_${stamp}@example.com`;
      const second = `gaps_me_new2_${stamp}@example.com`;
      const ask = (newEmail: string) =>
        request(app)
          .post("/api/v1/users/me/email")
          .set("Authorization", `Bearer ${token}`)
          .send({ newEmail, currentPassword: password });

      expect((await ask(first)).status).toBe(202);
      expect((await me(token)).body.data.user.pendingEmail).toBe(first);

      // A new request replaces the old one.
      expect((await ask(second)).status).toBe(202);
      expect((await me(token)).body.data.user.pendingEmail).toBe(second);

      // An expired link no longer counts.
      await pool.query(
        `UPDATE auth_tokens SET expires_at = CURRENT_TIMESTAMP - INTERVAL '1 minute'
         WHERE user_id = $1 AND type = 'EMAIL_CHANGE' AND used_at IS NULL`,
        [userId],
      );
      expect((await me(token)).body.data.user.pendingEmail).toBeNull();
    });
  });
});
