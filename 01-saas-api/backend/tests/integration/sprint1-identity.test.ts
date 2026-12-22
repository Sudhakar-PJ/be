import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { pool } from "../../src/config/database";
import { redis } from "../../src/config/redis";
import { notificationWorker } from "../../src/jobs/worker";
import { hashToken } from "../../src/lib/crypto";
import { emailService } from "../../src/services/email.service";
import { outboxRelayService } from "../../src/services/outbox-relay.service";

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 8000,
  intervalMs = 50,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

function extractRefreshCookie(res: request.Response): string {
  const setCookie = res.headers["set-cookie"] as unknown as string[] | undefined;
  const raw = setCookie?.find((c) => c.startsWith("refreshToken=")) ?? "";
  return raw.split(";")[0]?.replace("refreshToken=", "") ?? "";
}

describe(
  "Sprint 1: Identity Lifecycle, Password Reset & Session Tracking",
  { timeout: 30000 },
  () => {
    const email = `sprint1_${Date.now()}@example.com`;
    const initialPassword = "StrongPassword123!";
    const resetPassword = "NewStrongPassword456!";
    const changedPassword = "FinalStrongPassword789!";

    let accessToken: string;
    let refreshCookie: string;
    let userId: string;

    beforeAll(async () => {
      if (notificationWorker.isPaused()) {
        notificationWorker.resume();
      }
      const signupRes = await request(app).post("/api/v1/auth/signup").send({
        email,
        password: initialPassword,
        fullName: "Sprint One User",
      });
      expect(signupRes.status).toBe(201);
      accessToken = signupRes.body.data.accessToken as string;
      userId = signupRes.body.data.user.id as string;
      refreshCookie = extractRefreshCookie(signupRes);
    });

    beforeEach(async () => {
      emailService.clearSentEmails();
      const rlKeys = await redis.keys("rl:auth:*");
      if (rlKeys.length > 0) {
        await redis.del(...rlKeys);
      }
    });

    afterAll(async () => {
      await pool.query("DELETE FROM users WHERE id = $1", [userId]);
    });

    it("verifies email via outbox-dispatched token and blocks replay attacks", async () => {
      // Unknown email returns 200 (no user enumeration) and sends no email
      const unknownRes = await request(app)
        .post("/api/v1/auth/resend-verification")
        .send({ email: "nobody@example.com" });
      expect(unknownRes.status).toBe(200);

      const resendRes = await request(app).post("/api/v1/auth/resend-verification").send({ email });
      expect(resendRes.status).toBe(200);

      // Each resend issues a new token and invalidates the earlier ones. The worker delivers
      // emails in no fixed order, and the signup email may arrive before or after
      // beforeEach clears the outbox, so never pick a token by its position. Wait for the
      // first resend's email before sending the second, then ask the database which token
      // is the active one.
      const verificationTokens = () =>
        emailService
          .getSentEmails()
          .filter((e) => e.template === "email-verification" && e.to === email)
          .map((e) => e.payload.token as string);
      await outboxRelayService.processBatch();
      await waitFor(() => verificationTokens().length >= 1);

      const secondResend = await request(app)
        .post("/api/v1/auth/resend-verification")
        .send({ email });
      expect(secondResend.status).toBe(200);
      await outboxRelayService.processBatch();

      const active = await pool.query<{ token_hash: string }>(
        `SELECT token_hash FROM auth_tokens
         WHERE user_id = $1 AND type = 'EMAIL_VERIFICATION' AND used_at IS NULL`,
        [userId],
      );
      expect(active.rows).toHaveLength(1);
      const activeHash = active.rows[0]!.token_hash;
      await waitFor(() => verificationTokens().some((t) => hashToken(t) === activeHash));
      const tokens = [...new Set(verificationTokens())];
      const rawToken = tokens.find((t) => hashToken(t) === activeHash)!;
      const signupToken = tokens.find((t) => hashToken(t) !== activeHash)!;
      expect(rawToken).toBeTruthy();
      expect(signupToken).toBeTruthy();

      const staleRes = await request(app)
        .post("/api/v1/auth/verify-email")
        .send({ token: signupToken });
      expect(staleRes.status).toBe(400);

      const verifyRes = await request(app)
        .post("/api/v1/auth/verify-email")
        .send({ token: rawToken });
      expect(verifyRes.status).toBe(200);

      // Replay attempt must fail
      const replayRes = await request(app)
        .post("/api/v1/auth/verify-email")
        .send({ token: rawToken });
      expect(replayRes.status).toBe(400);
      expect(replayRes.body.code).toBe("INVALID_VERIFICATION_TOKEN");

      const meRes = await request(app)
        .get("/api/v1/users/me")
        .set("Authorization", `Bearer ${accessToken}`);
      expect(meRes.status).toBe(200);
      expect(meRes.body.data.user.isVerified).toBe(true);
      expect(meRes.body.data.user.hasPassword).toBe(true);
      expect(meRes.body.data.user.mfaEnabled).toBe(false);
      expect(meRes.body.data.user).not.toHaveProperty("passwordHash");
      expect(meRes.body.data.user).not.toHaveProperty("password_hash");
    });

    it("resets password, atomically revokes all sessions & active JWTs, and blocks token replay", async () => {
      const forgotRes = await request(app).post("/api/v1/auth/forgot-password").send({ email });
      expect(forgotRes.status).toBe(200);

      await outboxRelayService.processBatch();
      await waitFor(() =>
        emailService.getSentEmails().some((e) => e.template === "password-reset" && e.to === email),
      );

      const sent = emailService
        .getSentEmails()
        .find((e) => e.template === "password-reset" && e.to === email)!;
      const resetToken = sent.payload.token as string;

      const resetRes = await request(app)
        .post("/api/v1/auth/reset-password")
        .send({ token: resetToken, newPassword: resetPassword });
      expect(resetRes.status).toBe(200);

      // Replay of reset token must fail
      const replayRes = await request(app)
        .post("/api/v1/auth/reset-password")
        .send({ token: resetToken, newPassword: resetPassword });
      expect(replayRes.status).toBe(400);
      expect(replayRes.body.code).toBe("INVALID_RESET_TOKEN");

      // Pre-reset JWT must be immediately rejected via denylist:user_before
      const staleJwtRes = await request(app)
        .get("/api/v1/users/me")
        .set("Authorization", `Bearer ${accessToken}`);
      expect(staleJwtRes.status).toBe(401);
      expect(staleJwtRes.body.code).toBe("TOKEN_REVOKED");

      // Pre-reset refresh token must be revoked
      const staleRefreshRes = await request(app)
        .post("/api/v1/auth/refresh")
        .send({ refreshToken: refreshCookie });
      expect(staleRefreshRes.status).toBe(401);

      // Login with new password succeeds
      const loginRes = await request(app)
        .post("/api/v1/auth/login")
        .send({ email, password: resetPassword });
      expect(loginRes.status).toBe(200);
      accessToken = loginRes.body.data.accessToken as string;
      refreshCookie = extractRefreshCookie(loginRes);
    });

    it("updates profile, changes password, and manages active sessions across devices", async () => {
      // 1. Update profile
      const patchRes = await request(app)
        .patch("/api/v1/users/me")
        .set("Authorization", `Bearer ${accessToken}`)
        .send({
          fullName: "PJ Updated",
          timezone: "Asia/Kolkata",
          locale: "en-IN",
          avatarUrl: "https://example.com/avatar.png",
        });
      expect(patchRes.status).toBe(200);
      expect(patchRes.body.data.user.fullName).toBe("PJ Updated");
      expect(patchRes.body.data.user.timezone).toBe("Asia/Kolkata");

      // 2. Create two additional device sessions
      const device2Res = await request(app)
        .post("/api/v1/auth/login")
        .set("User-Agent", "Device-Two/1.0")
        .send({ email, password: resetPassword });
      expect(device2Res.status).toBe(200);

      const device3Res = await request(app)
        .post("/api/v1/auth/login")
        .set("User-Agent", "Device-Three/1.0")
        .send({ email, password: resetPassword });
      expect(device3Res.status).toBe(200);

      // 3. List active sessions (should be 3)
      const listRes = await request(app)
        .get("/api/v1/users/me/sessions")
        .set("Authorization", `Bearer ${accessToken}`);
      expect(listRes.status).toBe(200);
      expect(listRes.body.data.sessions).toHaveLength(3);

      // 4. Revoke a specific remote session by ID
      const remoteSession = (
        listRes.body.data.sessions as Array<{ id: string; userAgent: string | null }>
      ).find((s) => s.userAgent === "Device-Two/1.0")!;
      const delOneRes = await request(app)
        .delete(`/api/v1/users/me/sessions/${remoteSession.id}`)
        .set("Authorization", `Bearer ${accessToken}`);
      expect(delOneRes.status).toBe(204);

      // 5. Revoke all other sessions while preserving current refresh session
      const delOtherRes = await request(app)
        .delete("/api/v1/users/me/sessions/other")
        .set("Authorization", `Bearer ${accessToken}`)
        .send({ currentRefreshToken: refreshCookie });
      expect(delOtherRes.status).toBe(200);
      expect(delOtherRes.body.data.revokedCount).toBe(1);

      const afterListRes = await request(app)
        .get("/api/v1/users/me/sessions")
        .set("Authorization", `Bearer ${accessToken}`);
      expect(afterListRes.body.data.sessions).toHaveLength(1);

      // 6. Change password rejects wrong currentPassword and succeeds on valid currentPassword
      const wrongPwdRes = await request(app)
        .post("/api/v1/users/me/change-password")
        .set("Authorization", `Bearer ${accessToken}`)
        .send({ currentPassword: "WrongPassword!", newPassword: changedPassword });
      expect(wrongPwdRes.status).toBe(401);

      const changePwdRes = await request(app)
        .post("/api/v1/users/me/change-password")
        .set("Authorization", `Bearer ${accessToken}`)
        .send({ currentPassword: resetPassword, newPassword: changedPassword });
      expect(changePwdRes.status).toBe(200);

      // Old JWT is immediately revoked
      const postChangeRes = await request(app)
        .get("/api/v1/users/me")
        .set("Authorization", `Bearer ${accessToken}`);
      expect(postChangeRes.status).toBe(401);
    });
  },
);
