import { check, group } from "k6";
import exec from "k6/execution";
import { Api, think, json } from "../lib/client.js";
import { EMAIL_SAFE, THINK_SCALE } from "../lib/config.js";
import { session } from "../lib/session.js";

const chance = (p) => Math.random() < p;

/** Account housekeeping: profile, devices, security log, signing out and back in. */
export function account() {
  const s = session(["MEMBER", "VIEWER", "ADMIN"]);
  if (!s) return;
  const { api } = s;

  group("profile", () => {
    api.get("/api/v1/users/me", { name: "GET /users/me", tenant: false });
    if (chance(0.3)) {
      api.patch("/api/v1/users/me", { timezone: chance(0.5) ? "Europe/Berlin" : "Asia/Kolkata" }, {
        name: "PATCH /users/me",
        tenant: false,
      });
    }
  });
  think(1, 3, THINK_SCALE);

  group("security", () => {
    api.get("/api/v1/users/me/sessions", { name: "GET /users/me/sessions", tenant: false });
    const first = api.get("/api/v1/users/me/security-events?limit=10", {
      name: "GET /users/me/security-events",
      tenant: false,
    });
    const cursor = json(first, "data.pageInfo.endCursor");
    if (cursor && chance(0.4)) {
      const second = api.get(`/api/v1/users/me/security-events?limit=10&cursor=${encodeURIComponent(cursor)}`, {
        name: "GET /users/me/security-events (page 2)",
        tenant: false,
      });
      const a = (json(first, "data.events") || []).map((e) => e.id);
      const b = (json(second, "data.events") || []).map((e) => e.id);
      check(second, { "security log pages don't overlap": () => b.every((id) => !a.includes(id)) });
    }
  });
  think(2, 5, THINK_SCALE);

  // Signing out and in again (another device, end of day). Kept rare: logins are limited
  // to 20/min per IP, and on remote runs every VU shares one IP.
  if (chance(0.05)) {
    group("sign out and in", () => {
      const refreshToken = api.refreshToken;
      api.post("/api/v1/auth/logout", refreshToken ? { refreshToken } : {}, {
        name: "POST /auth/logout",
        tenant: false,
        expect: [200, 204],
      });
      api.refreshToken = null;
      api.login(api.email, api.password);
    });
  }

  // Flows that send email: only against a mock-email API (ALLOW_EMAIL=1).
  if (!EMAIL_SAFE && chance(0.05)) {
    group("new visitor signs up", () => {
      const visitor = new Api({ ipSeed: 50000 + exec.vu.idInTest, userAgent: "k6-signup" });
      const email = `signup-${exec.vu.idInTest}-${Date.now()}@loadtest.example.com`;
      visitor.post(
        "/api/v1/auth/signup",
        { email, password: "LoadTest-Passw0rd!", fullName: "Load Visitor" },
        { name: "POST /auth/signup", auth: false, tenant: false, expect: [201, 429] },
      );
      visitor.post("/api/v1/auth/resend-verification", { email }, {
        name: "POST /auth/resend-verification",
        auth: false,
        tenant: false,
        expect: [200, 202, 204, 429],
      });
      visitor.post("/api/v1/auth/forgot-password", { email }, {
        name: "POST /auth/forgot-password",
        auth: false,
        tenant: false,
        expect: [200, 202, 204, 429],
      });
    });
  }
  think(3, 8, THINK_SCALE);
}
