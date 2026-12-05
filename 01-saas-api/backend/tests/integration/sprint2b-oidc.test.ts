import crypto from "crypto";
import http from "http";
import jwt from "jsonwebtoken";
import request from "supertest";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { pool } from "../../src/config/database";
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
    const state = authUrl.searchParams.get("state")!;
    const nonce = authUrl.searchParams.get("nonce")!;
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");

    nextIdTokenClaims = {
      sub: `google-sub-${Date.now()}`,
      email: `alice_${Date.now()}@acme.com`,
      email_verified: true,
      name: "Alice Acme",
      nonce,
    };

    // 2. Callback succeeds
    const cbRes = await request(app)
      .get("/api/v1/auth/oidc/mock-google/callback")
      .query({ code: "auth-code-123", state });
    expect(cbRes.status).toBe(200);
    const oidcUserId = cbRes.body.data.user.id as string;
    const oidcAccessToken = cbRes.body.data.accessToken as string;
    createdUserIds.push(oidcUserId);

    // 3. Replaying the same state (CSRF / replay) fails
    const replayStateRes = await request(app)
      .get("/api/v1/auth/oidc/mock-google/callback")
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
    const start1 = await request(app).get("/api/v1/auth/oidc/mock-google");
    const state1 = start1.body.data.state as string;
    nextIdTokenClaims = {
      sub: "evil-sub-1",
      email: "evil@acme.com",
      email_verified: true,
      nonce: "wrong-nonce",
    };
    const badNonceRes = await request(app)
      .get("/api/v1/auth/oidc/mock-google/callback")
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

    const start2 = await request(app).get("/api/v1/auth/oidc/mock-google");
    const state2 = start2.body.data.state as string;
    const nonce2 = new URL(start2.body.data.authorizationUrl as string).searchParams.get("nonce")!;
    nextIdTokenClaims = {
      sub: "attacker-sub-2",
      email: victimEmail,
      email_verified: false,
      nonce: nonce2,
    };

    const takeoverRes = await request(app)
      .get("/api/v1/auth/oidc/mock-google/callback")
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
});
