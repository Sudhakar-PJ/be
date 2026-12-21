import request from "supertest";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { pool } from "../../src/config/database";
import { redis } from "../../src/config/redis";
import { generateTotpCode } from "../../src/lib/totp";

describe(
  "Sprint 2: MFA Engine (TOTP, Backup Codes & Tenant 2FA Policy)",
  { timeout: 30000 },
  () => {
    const email = `sprint2_mfa_${Date.now()}@example.com`;
    const no2faEmail = `sprint2_no2fa_${Date.now()}@example.com`;
    const password = "StrongPassword123!";
    const tenantId = uuidv7();

    let userId: string;
    let no2faUserId: string;
    let accessToken: string;
    let no2faToken: string;
    let totpSecret: string;
    let backupCodes: string[] = [];

    beforeAll(async () => {
      await pool.query(
        `INSERT INTO tenants (id, name, slug, enforce_2fa) VALUES ($1, 'MFA Corp', $2, TRUE)`,
        [tenantId, `mfa-corp-${Date.now()}`],
      );

      const signup1 = await request(app).post("/api/v1/auth/signup").send({
        email,
        password,
        fullName: "MFA User",
      });
      expect(signup1.status).toBe(201);
      userId = signup1.body.data.user.id as string;
      accessToken = signup1.body.data.accessToken as string;

      const signup2 = await request(app).post("/api/v1/auth/signup").send({
        email: no2faEmail,
        password,
        fullName: "No 2FA User",
      });
      expect(signup2.status).toBe(201);
      no2faUserId = signup2.body.data.user.id as string;
      no2faToken = signup2.body.data.accessToken as string;

      await pool.query(
        `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER'), ($1, $3, 'MEMBER')`,
        [tenantId, userId, no2faUserId],
      );
    });

    beforeEach(async () => {
      const rlKeys = await redis.keys("rl:auth:*");
      if (rlKeys.length > 0) {
        await redis.del(...rlKeys);
      }
    });

    afterAll(async () => {
      await pool.query("DELETE FROM tenants WHERE id = $1", [tenantId]);
      await pool.query("DELETE FROM users WHERE id IN ($1, $2)", [userId, no2faUserId]);
    });

    it("sets up encrypted TOTP, verifies RFC 6238 code, and blocks same-window replay", async () => {
      // Step-up re-auth: a bare access token is not enough to enroll an authenticator
      const noReauth = await request(app)
        .post("/api/v1/auth/mfa/totp/setup")
        .set("Authorization", `Bearer ${accessToken}`);
      expect(noReauth.status).toBe(403);
      expect(noReauth.body.code).toBe("REAUTH_REQUIRED");

      const setupRes = await request(app)
        .post("/api/v1/auth/mfa/totp/setup")
        .set("Authorization", `Bearer ${accessToken}`)
        .send({ currentPassword: password });
      expect(setupRes.status).toBe(200);
      totpSecret = setupRes.body.data.secret as string;
      expect(setupRes.body.data.otpauthUri).toContain("otpauth://totp/");

      // Verify secret is envelope-encrypted at rest in Postgres
      const dbRow = await pool.query<{ totp_secret_encrypted: string }>(
        `SELECT totp_secret_encrypted FROM user_mfa_settings WHERE user_id = $1`,
        [userId],
      );
      expect(dbRow.rows[0]?.totp_secret_encrypted.startsWith("v1:")).toBe(true);
      expect(dbRow.rows[0]?.totp_secret_encrypted).not.toContain(totpSecret);

      // Wrong code is rejected
      const badEnable = await request(app)
        .post("/api/v1/auth/mfa/totp/enable")
        .set("Authorization", `Bearer ${accessToken}`)
        .send({ code: "000000", currentPassword: password });
      expect(badEnable.status).toBe(401);

      // Valid code enables TOTP
      const currentCode = generateTotpCode(totpSecret, Date.now());
      const enableRes = await request(app)
        .post("/api/v1/auth/mfa/totp/enable")
        .set("Authorization", `Bearer ${accessToken}`)
        .send({ code: currentCode, currentPassword: password });
      expect(enableRes.status).toBe(200);

      const meAfterEnable = await request(app)
        .get("/api/v1/users/me")
        .set("Authorization", `Bearer ${accessToken}`);
      expect(meAfterEnable.status).toBe(200);
      expect(meAfterEnable.body.data.user.mfaEnabled).toBe(true);

      // Login now returns two-step mfaToken (no accessToken yet!)
      const loginRes = await request(app).post("/api/v1/auth/login").send({ email, password });
      expect(loginRes.status).toBe(200);
      expect(loginRes.body.data.mfaRequired).toBe(true);
      expect(loginRes.body.data.accessToken).toBeUndefined();
      const mfaToken = loginRes.body.data.mfaToken as string;

      // Using mfaToken directly as Bearer token must be rejected
      const bypassRes = await request(app)
        .get("/api/v1/users/me")
        .set("Authorization", `Bearer ${mfaToken}`);
      expect(bypassRes.status).toBe(401);

      // Replaying the same TOTP code used during enable must fail
      const replayRes = await request(app)
        .post("/api/v1/auth/mfa/verify")
        .send({ mfaToken, totpCode: currentCode });
      expect(replayRes.status).toBe(401);
      expect(replayRes.body.code).toBe("MFA_CODE_REPLAYED");

      // Next 30s drift step succeeds and issues real tokens
      const nextStepCode = generateTotpCode(totpSecret, Date.now() + 30_000);
      const verifyRes = await request(app)
        .post("/api/v1/auth/mfa/verify")
        .send({ mfaToken, totpCode: nextStepCode });
      expect(verifyRes.status).toBe(200);
      expect(verifyRes.body.data.accessToken).toBeTruthy();
      const passwordOnlyToken = accessToken;
      accessToken = verifyRes.body.data.accessToken as string;

      // The MFA challenge token is single-use: it cannot mint a second session
      const reuseRes = await request(app)
        .post("/api/v1/auth/mfa/verify")
        .send({ mfaToken, totpCode: generateTotpCode(totpSecret, Date.now() + 60_000) });
      expect(reuseRes.status).toBe(401);
      expect(reuseRes.body.code).toBe("MFA_TOKEN_USED");

      // A session that never passed MFA is refused by an enforce_2fa workspace even
      // though the user is now enrolled
      const notMfaSession = await request(app)
        .get("/api/v1/projects")
        .set("Authorization", `Bearer ${passwordOnlyToken}`)
        .set("X-Tenant-ID", tenantId);
      expect(notMfaSession.status).toBe(403);
      expect(notMfaSession.body.code).toBe("MFA_REQUIRED");
    });

    it("locks an MFA challenge token after repeated wrong codes", async () => {
      const loginRes = await request(app).post("/api/v1/auth/login").send({ email, password });
      const mfaToken = loginRes.body.data.mfaToken as string;

      for (let i = 0; i < 5; i++) {
        const bad = await request(app)
          .post("/api/v1/auth/mfa/verify")
          .send({ mfaToken, backupCode: `wrong-code-${i}` });
        expect(bad.status).toBe(401);
      }
      const locked = await request(app)
        .post("/api/v1/auth/mfa/verify")
        .send({ mfaToken, totpCode: generateTotpCode(totpSecret, Date.now() + 90_000) });
      expect(locked.status).toBe(401);
      expect(locked.body.code).toBe("MFA_TOKEN_LOCKED");

      await redis.del(`mfa:fail:user:${userId}`);
    });

    it("generates single-use backup codes and enforces tenant-level 2FA policy", async () => {
      // 1. Generate 10 backup codes
      const genRes = await request(app)
        .post("/api/v1/auth/mfa/backup-codes/generate")
        .set("Authorization", `Bearer ${accessToken}`)
        .send({ currentPassword: password });
      expect(genRes.status).toBe(200);
      backupCodes = genRes.body.data.backupCodes as string[];
      expect(backupCodes).toHaveLength(10);

      // 2. Complete two-step login with backupCode[0], then verify replay is blocked
      const loginRes = await request(app).post("/api/v1/auth/login").send({ email, password });
      const mfaToken = loginRes.body.data.mfaToken as string;

      const verifyBackupRes = await request(app)
        .post("/api/v1/auth/mfa/verify")
        .send({ mfaToken, backupCode: backupCodes[0] });
      expect(verifyBackupRes.status).toBe(200);
      expect(verifyBackupRes.body.data.accessToken).toBeTruthy();

      const loginRes2 = await request(app).post("/api/v1/auth/login").send({ email, password });
      const mfaToken2 = loginRes2.body.data.mfaToken as string;

      const replayBackupRes = await request(app)
        .post("/api/v1/auth/mfa/verify")
        .send({ mfaToken: mfaToken2, backupCode: backupCodes[0] });
      expect(replayBackupRes.status).toBe(401);
      expect(replayBackupRes.body.code).toBe("INVALID_BACKUP_CODE");

      // 3. Tenant enforce_2fa blocks user without 2FA (403 MFA_SETUP_REQUIRED)
      const blockedRes = await request(app)
        .get("/api/v1/projects")
        .set("Authorization", `Bearer ${no2faToken}`)
        .set("X-Tenant-ID", tenantId);
      expect(blockedRes.status).toBe(403);
      expect(blockedRes.body.code).toBe("MFA_SETUP_REQUIRED");

      // 4. User with 2FA enabled is allowed
      const allowedRes = await request(app)
        .get("/api/v1/projects")
        .set("Authorization", `Bearer ${accessToken}`)
        .set("X-Tenant-ID", tenantId);
      expect(allowedRes.status).toBe(200);
    });

    it("disables TOTP only when both password and valid TOTP code are provided", async () => {
      const prevStepCode = generateTotpCode(totpSecret, Date.now() - 30_000);
      const disableRes = await request(app)
        .post("/api/v1/auth/mfa/totp/disable")
        .set("Authorization", `Bearer ${accessToken}`)
        .send({ password, code: prevStepCode });
      expect(disableRes.status).toBe(200);

      // Login no longer requires MFA
      const loginRes = await request(app).post("/api/v1/auth/login").send({ email, password });
      expect(loginRes.status).toBe(200);
      expect(loginRes.body.data.accessToken).toBeTruthy();
    });
  },
);
