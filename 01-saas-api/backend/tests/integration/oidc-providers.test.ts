import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectDocumented } from "../helpers/contract";

/*
 * GET /auth/oidc: the providers the sign-in and sign-up pages offer. This file gets its own
 * module registry, so the OIDC service is built here with no provider credentials in the
 * environment, then providers are registered the way configuration would add them.
 */

const OIDC_ENV = [
  "OIDC_GOOGLE_CLIENT_ID",
  "OIDC_GOOGLE_CLIENT_SECRET",
  "OIDC_MICROSOFT_CLIENT_ID",
  "OIDC_MICROSOFT_CLIENT_SECRET",
] as const;

describe("GET /auth/oidc (configured SSO providers)", () => {
  const saved = new Map<string, string | undefined>();
  let app: typeof import("../../src/app").app;
  let oidcService: typeof import("../../src/modules/auth/oidc.service").oidcService;
  let redis: typeof import("../../src/config/redis").redis;

  beforeAll(async () => {
    for (const name of OIDC_ENV) {
      saved.set(name, process.env[name]);
      delete process.env[name];
    }
    ({ app } = await import("../../src/app"));
    ({ oidcService } = await import("../../src/modules/auth/oidc.service"));
    ({ redis } = await import("../../src/config/redis"));
  });

  afterAll(() => {
    for (const [name, value] of saved) {
      if (value !== undefined) process.env[name] = value;
    }
  });

  it("is empty when no provider is configured", async () => {
    const res = await request(app).get("/api/v1/auth/oidc");
    expectDocumented("GET /auth/oidc", res);
    expect(res.body).toEqual({ status: "success", data: { providers: [] } });
    expect(res.headers["cache-control"]).toBe("public, max-age=300");
  });

  it("lists only configured providers, sorted, without any of their settings", async () => {
    const config = (name: string) => ({
      clientId: `${name}-client-id`,
      clientSecret: `${name}-client-secret`,
      authorizationEndpoint: `https://idp.example/${name}/authorize`,
      tokenEndpoint: `https://idp.example/${name}/token`,
      jwksUri: `https://idp.example/${name}/jwks`,
      issuer: `https://idp.example/${name}`,
      redirectUri: `http://localhost:4000/api/v1/auth/oidc/${name}/callback`,
    });
    oidcService.registerProvider("microsoft", config("microsoft"));
    oidcService.registerProvider("Google", config("google"));

    const res = await request(app).get("/api/v1/auth/oidc");
    expectDocumented("GET /auth/oidc", res);
    expect(res.body.data.providers).toEqual(["google", "microsoft"]);
    expect(JSON.stringify(res.body)).not.toContain("client");
  });

  it("doesn't spend the per-IP sign-in budget (page views aren't sign-in attempts)", async () => {
    const ip = "203.0.113.77";
    const stale = await redis.keys("rl:auth:*");
    if (stale.length > 0) await redis.del(...stale);
    for (let i = 0; i < 25; i += 1) {
      const res = await request(app).get("/api/v1/auth/oidc").set("X-Forwarded-For", ip);
      expect(res.status).toBe(200);
    }
    const login = await request(app)
      .post("/api/v1/auth/login")
      .set("X-Forwarded-For", ip)
      .send({ email: "nobody-oidc-providers@example.com", password: "WrongPassword123!" });
    expect(login.status).toBe(401);
  });
});
