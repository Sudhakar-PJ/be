import { expectDocumented } from "../helpers/contract";
import crypto from "crypto";
import http from "http";
import jwt from "jsonwebtoken";
import request from "supertest";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { pool } from "../../src/config/database";
import { env } from "../../src/config/env";
import { redis } from "../../src/config/redis";
import { oidcService } from "../../src/modules/auth/oidc.service";

describe("Proposed Sprint: OAuth 2.0 / OIDC PKCE & Tenant SSO", { timeout: 30000 }, () => {
  const idpKeys = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const idpJwk = {
    ...crypto.createPublicKey(idpKeys.publicKey).export({ format: "jwk" }),
    kid: "mock-idp-k1",
    use: "sig",
    alg: "RS256",
  };

  let mockIdpServer: http.Server;
  let idpBaseUrl: string;
  let nextIdTokenClaims: Record<string, unknown> = {};

  const ssoTenantId = uuidv7();
  const createdUserIds: string[] = [];

  /** Starts a flow and returns the state/nonce plus the browser-binding cookie. */
  async function startFlow(): Promise<{ state: string; nonce: string; cookie: string }> {
    const res = await request(app).get("/api/v1/auth/oidc/mock-google");
    expectDocumented("GET /auth/oidc/{provider}", res);
    const url = new URL(res.body.data.authorizationUrl as string);
    const setCookie = ([] as string[]).concat(res.headers["set-cookie"] ?? []);
    const stateCookie = setCookie.find((c) => c.startsWith("oidc_state="));
    expect(stateCookie).toBeTruthy();
    return {
      state: url.searchParams.get("state")!,
      nonce: url.searchParams.get("nonce")!,
      cookie: stateCookie!.split(";")[0]!,
    };
  }

  beforeAll(async () => {
    mockIdpServer = http.createServer((req, res) => {
      if (req.method === "GET" && req.url === "/.well-known/jwks.json") {
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ keys: [idpJwk] }));
        return;
      }

      if (req.method === "POST" && req.url === "/token") {
        req.resume();
        req.on("end", () => {
          const idToken = jwt.sign(nextIdTokenClaims, idpKeys.privateKey, {
            algorithm: "RS256",
            keyid: "mock-idp-k1",
            issuer: idpBaseUrl,
            audience: "mock-client-id",
            expiresIn: "5m",
          });
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ access_token: "idp-access", id_token: idToken }));
        });
        return;
      }

      res.statusCode = 404;
      res.end();
    });

    await new Promise<void>((resolve) => {
      mockIdpServer.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = mockIdpServer.address() as { port: number };
    idpBaseUrl = `http://127.0.0.1:${addr.port}`;

    oidcService.registerProvider("mock-google", {
      clientId: "mock-client-id",
      clientSecret: "mock-client-secret",
      authorizationEndpoint: `${idpBaseUrl}/authorize`,
      tokenEndpoint: `${idpBaseUrl}/token`,
      jwksUri: `${idpBaseUrl}/.well-known/jwks.json`,
      issuer: idpBaseUrl,
      redirectUri: "http://localhost:4000/api/v1/auth/oidc/mock-google/callback",
    });

    await pool.query(
      `INSERT INTO tenants (id, name, slug, sso_required, allowed_sso_domains)
       VALUES ($1, 'SSO Corp', $2, TRUE, ARRAY['acme.com'])`,
      [ssoTenantId, `sso-corp-${Date.now()}`],
    );
  });

  beforeEach(async () => {
    const rlKeys = await redis.keys("rl:auth:*");
    if (rlKeys.length > 0) {
      await redis.del(...rlKeys);
    }
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => mockIdpServer.close(() => resolve()));
    await pool.query("DELETE FROM tenants WHERE id = $1", [ssoTenantId]);
    if (createdUserIds.length > 0) {
      await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [createdUserIds]);
    }
  });

  it("completes PKCE OIDC flow, blocks state replay, and enforces tenant SSO", async () => {
    // 1. Start OIDC flow
    const startRes = await request(app).get("/api/v1/auth/oidc/mock-google");
    expect(startRes.status).toBe(200);
    const authUrl = new URL(startRes.body.data.authorizationUrl as string);
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    const { state, nonce, cookie } = await startFlow();

    nextIdTokenClaims = {
      sub: `google-sub-${Date.now()}`,
      email: `alice_${Date.now()}@acme.com`,
      email_verified: true,
      name: "Alice Acme",
      nonce,
    };

    // 2a. Callback without the browser-binding cookie is refused (login CSRF)
    const noCookieRes = await request(app)
      .get("/api/v1/auth/oidc/mock-google/callback")
      .query({ code: "auth-code-123", state });
    expect(noCookieRes.status).toBe(401);
    expect(noCookieRes.body.code).toBe("OIDC_STATE_MISMATCH");

    // 2b. Callback succeeds
    const cbRes = await request(app)
      .get("/api/v1/auth/oidc/mock-google/callback")
      .set("Cookie", cookie)
      .query({ code: "auth-code-123", state });
    expectDocumented("GET /auth/oidc/{provider}/callback", cbRes);
    const oidcUserId = cbRes.body.data.user.id as string;
    const oidcAccessToken = cbRes.body.data.accessToken as string;
    createdUserIds.push(oidcUserId);

    // 3. Replaying the same state (CSRF / replay) fails
    const replayStateRes = await request(app)
      .get("/api/v1/auth/oidc/mock-google/callback")
      .set("Cookie", cookie)
      .query({ code: "auth-code-123", state });
    expect(replayStateRes.status).toBe(401);
    expect(replayStateRes.body.code).toBe("OIDC_INVALID_STATE");

    // 4. Add OIDC user to SSO-enforced tenant -> allowed
    await pool.query(
      `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
      [ssoTenantId, oidcUserId],
    );
    const ssoAllowedRes = await request(app)
      .get("/api/v1/projects")
      .set("Authorization", `Bearer ${oidcAccessToken}`)
      .set("X-Tenant-ID", ssoTenantId);
    expect(ssoAllowedRes.status).toBe(200);
  });

  it("blocks ID token nonce mismatch and unverified email account takeover, and blocks password login on SSO tenant", async () => {
    // 1. Nonce mismatch
    const { state: state1, cookie: cookie1 } = await startFlow();
    nextIdTokenClaims = {
      sub: "evil-sub-1",
      email: "evil@acme.com",
      email_verified: true,
      nonce: "wrong-nonce",
    };
    const badNonceRes = await request(app)
      .get("/api/v1/auth/oidc/mock-google/callback")
      .set("Cookie", cookie1)
      .query({ code: "c1", state: state1 });
    expect(badNonceRes.status).toBe(401);
    expect(badNonceRes.body.code).toBe("OIDC_INVALID_NONCE");

    // 2. Victim signs up with password; attacker tries unverified email link
    const victimEmail = `victim_${Date.now()}@acme.com`;
    const victimRes = await request(app).post("/api/v1/auth/signup").send({
      email: victimEmail,
      password: "StrongPassword123!",
      fullName: "Victim User",
    });
    expect(victimRes.status).toBe(201);
    const victimId = victimRes.body.data.user.id as string;
    const victimPasswordToken = victimRes.body.data.accessToken as string;
    createdUserIds.push(victimId);

    const { state: state2, nonce: nonce2, cookie: cookie2 } = await startFlow();
    nextIdTokenClaims = {
      sub: "attacker-sub-2",
      email: victimEmail,
      email_verified: false,
      nonce: nonce2,
    };

    const takeoverRes = await request(app)
      .get("/api/v1/auth/oidc/mock-google/callback")
      .set("Cookie", cookie2)
      .query({ code: "c2", state: state2 });
    expect(takeoverRes.status).toBe(403);
    expect(takeoverRes.body.code).toBe("OIDC_EMAIL_NOT_VERIFIED");

    // 3. Password-authenticated user is blocked from SSO-enforced tenant
    await pool.query(
      `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
      [ssoTenantId, victimId],
    );
    const blockedPwdRes = await request(app)
      .get("/api/v1/projects")
      .set("Authorization", `Bearer ${victimPasswordToken}`)
      .set("X-Tenant-ID", ssoTenantId);
    expect(blockedPwdRes.status).toBe(403);
    expect(blockedPwdRes.body.code).toBe("SSO_REQUIRED");
  });

  it("SSO login on an unverified pre-registered account revokes the pre-registrant's credentials", async () => {
    // Attacker pre-registers the victim's email with a password they control (never verified)
    const victimEmail = `prehijack_${Date.now()}@acme.com`;
    const attackerPassword = "AttackerPassword123!";
    const preReg = await request(app).post("/api/v1/auth/signup").send({
      email: victimEmail,
      password: attackerPassword,
      fullName: "Squatter",
    });
    expect(preReg.status).toBe(201);
    const accountId = preReg.body.data.user.id as string;
    const attackerToken = preReg.body.data.accessToken as string;
    createdUserIds.push(accountId);

    // Real owner signs in with a provider-verified email
    const { state, nonce, cookie } = await startFlow();
    nextIdTokenClaims = {
      sub: `owner-sub-${Date.now()}`,
      email: victimEmail,
      email_verified: true,
      nonce,
    };
    const cb = await request(app)
      .get("/api/v1/auth/oidc/mock-google/callback")
      .set("Cookie", cookie)
      .query({ code: "c3", state });
    expect(cb.status).toBe(200);
    expect(cb.body.data.user.id).toBe(accountId);
    const ownerToken = cb.body.data.accessToken as string;

    // The squatter's password and live token no longer work; the owner's session does
    const attackerLogin = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: victimEmail, password: attackerPassword });
    expect(attackerLogin.status).toBe(401);

    const attackerMe = await request(app)
      .get("/api/v1/users/me")
      .set("Authorization", `Bearer ${attackerToken}`);
    expect(attackerMe.status).toBe(401);

    const ownerMe = await request(app)
      .get("/api/v1/users/me")
      .set("Authorization", `Bearer ${ownerToken}`);
    expect(ownerMe.status).toBe(200);

    const sessions = await pool.query(
      `SELECT 1 FROM sessions WHERE user_id = $1 AND is_revoked = FALSE AND auth_method = 'password'`,
      [accountId],
    );
    expect(sessions.rowCount).toBe(0);
  });

  it("in redirect mode, signs the browser in and sends it back to the app", async () => {
    const mutableEnv = env as { OIDC_CALLBACK_REDIRECT: boolean };
    mutableEnv.OIDC_CALLBACK_REDIRECT = true;
    try {
      const { state, nonce, cookie } = await startFlow();
      nextIdTokenClaims = {
        sub: `redirect-sub-${Date.now()}`,
        email: `redirect_${Date.now()}@example.com`,
        email_verified: true,
        name: "Redirect User",
        nonce,
      };
      const ok = await request(app)
        .get("/api/v1/auth/oidc/mock-google/callback")
        .set("Cookie", cookie)
        .query({ code: "redirect-code", state });
      expect(ok.status).toBe(303);
      const location = new URL(ok.headers.location as string);
      expect(`${location.origin}${location.pathname}`).toBe(`${env.APP_BASE_URL}/sso/callback`);
      expect(location.hash).toBe("#status=signed-in");
      expect(location.search).toBe("");
      expect(ok.headers["referrer-policy"]).toBe("no-referrer");
      const refresh = ([] as string[])
        .concat(ok.headers["set-cookie"] ?? [])
        .find((c) => c.startsWith("refreshToken="));
      expect(refresh).toBeTruthy();

      // The app signs in from that cookie.
      const session = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", refresh!.split(";")[0]!);
      expect(session.status).toBe(200);
      createdUserIds.push(session.body.data.user.id as string);

      // Failures come back as a code in the fragment.
      const replay = await request(app)
        .get("/api/v1/auth/oidc/mock-google/callback")
        .set("Cookie", cookie)
        .query({ code: "redirect-code", state });
      expect(replay.status).toBe(303);
      expect(new URL(replay.headers.location as string).hash).toBe("#error=OIDC_INVALID_STATE");
    } finally {
      mutableEnv.OIDC_CALLBACK_REDIRECT = false;
    }
  });
});
