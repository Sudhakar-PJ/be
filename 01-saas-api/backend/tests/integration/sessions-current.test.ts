import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { pool } from "../../src/config/database";
import { redis } from "../../src/config/redis";
import { verifyAccessToken } from "../../src/lib/crypto";

function extractRefreshCookie(res: request.Response): string {
  const setCookie = res.headers["set-cookie"] as unknown as string[] | undefined;
  const raw = setCookie?.find((c) => c.startsWith("refreshToken=")) ?? "";
  return raw.split(";")[0]?.replace("refreshToken=", "") ?? "";
}

interface SessionRow {
  id: string;
  userAgent: string | null;
  current: boolean;
}

/**
 * The browser's refresh cookie is scoped to /api/v1/auth, so the /users/me/sessions
 * routes never see it. The access token's `sid` claim (the session family) is how they
 * tell which session is the caller's.
 */
describe("Sessions: the current one is marked and kept", { timeout: 30000 }, () => {
  const email = `sessions_current_${Date.now()}@example.com`;
  const password = "StrongPassword123!";
  let userId: string;

  async function login(userAgent: string) {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .set("User-Agent", userAgent)
      .send({ email, password });
    expect(res.status).toBe(200);
    return {
      accessToken: res.body.data.accessToken as string,
      refreshToken: extractRefreshCookie(res),
    };
  }

  async function listSessions(accessToken: string): Promise<SessionRow[]> {
    const res = await request(app)
      .get("/api/v1/users/me/sessions")
      .set("Authorization", `Bearer ${accessToken}`);
    expect(res.status).toBe(200);
    return res.body.data.sessions as SessionRow[];
  }

  beforeAll(async () => {
    const signupRes = await request(app)
      .post("/api/v1/auth/signup")
      .send({ email, password, fullName: "Sessions User" });
    expect(signupRes.status).toBe(201);
    userId = signupRes.body.data.user.id as string;
  });

  beforeEach(async () => {
    const rlKeys = await redis.keys("rl:auth:*");
    if (rlKeys.length > 0) await redis.del(...rlKeys);
  });

  afterAll(async () => {
    await pool.query("DELETE FROM users WHERE id = $1", [userId]);
  });

  it("puts the session family in the access token as sid", async () => {
    const laptop = await login("Laptop/1.0");
    const { sid } = verifyAccessToken(laptop.accessToken);
    expect(sid).toEqual(expect.any(String));

    const { rows } = await pool.query<{ family_id: string }>(
      "SELECT family_id FROM sessions WHERE user_id = $1 AND user_agent = 'Laptop/1.0' AND is_revoked = FALSE",
      [userId],
    );
    expect(rows.map((r) => r.family_id)).toEqual([sid]);
  });

  it("marks the caller's session as current, also after a refresh rotation", async () => {
    const phone = await login("Phone/1.0");
    const tablet = await login("Tablet/1.0");

    const fromPhone = await listSessions(phone.accessToken);
    expect(fromPhone.filter((s) => s.current).map((s) => s.userAgent)).toEqual(["Phone/1.0"]);

    const fromTablet = await listSessions(tablet.accessToken);
    expect(fromTablet.filter((s) => s.current).map((s) => s.userAgent)).toEqual(["Tablet/1.0"]);

    // A refresh replaces the session row; the old access token (still valid) and the new
    // one both point at the same family, so both still see the rotated row as current.
    const refreshRes = await request(app)
      .post("/api/v1/auth/refresh")
      .set("User-Agent", "Phone/1.0")
      .set("Cookie", [`refreshToken=${phone.refreshToken}`])
      .send();
    expect(refreshRes.status).toBe(200);
    const rotatedAccessToken = refreshRes.body.data.accessToken as string;
    expect(verifyAccessToken(rotatedAccessToken).sid).toBe(
      verifyAccessToken(phone.accessToken).sid,
    );

    for (const token of [phone.accessToken, rotatedAccessToken]) {
      const sessions = await listSessions(token);
      expect(sessions.filter((s) => s.current)).toHaveLength(1);
      expect(sessions.find((s) => s.current)?.userAgent).toBe("Phone/1.0");
    }
  });

  it("signs out every other session but keeps this one, with no refresh token sent", async () => {
    const desk = await login("Desk/1.0");
    const other = await login("Other/1.0");

    const before = await listSessions(desk.accessToken);
    expect(before.length).toBeGreaterThanOrEqual(2);

    // What the browser sends: the access token only (the cookie isn't sent to /users).
    const revokeRes = await request(app)
      .delete("/api/v1/users/me/sessions/other")
      .set("Authorization", `Bearer ${desk.accessToken}`)
      .send({});
    expect(revokeRes.status).toBe(200);
    expect(revokeRes.body.data.revokedCount).toBe(before.length - 1);

    const after = await listSessions(desk.accessToken);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ userAgent: "Desk/1.0", current: true });

    // This browser can still refresh; the other one can't.
    const deskRefresh = await request(app)
      .post("/api/v1/auth/refresh")
      .set("Cookie", [`refreshToken=${desk.refreshToken}`])
      .send();
    expect(deskRefresh.status).toBe(200);

    const otherRefresh = await request(app)
      .post("/api/v1/auth/refresh")
      .set("Cookie", [`refreshToken=${other.refreshToken}`])
      .send();
    expect(otherRefresh.status).toBe(401);
  });
});
