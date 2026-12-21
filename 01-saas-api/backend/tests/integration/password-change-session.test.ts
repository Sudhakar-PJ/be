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

describe("Changing the password keeps this browser signed in", { timeout: 30000 }, () => {
  const email = `password_change_${Date.now()}@example.com`;
  const oldPassword = "StrongPassword123!";
  const newPassword = "EvenStrongerPassword456!";
  let userId: string;

  async function login(userAgent: string, password: string) {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .set("User-Agent", userAgent)
      .send({ email, password });
    return {
      status: res.status,
      accessToken: res.body.data?.accessToken as string,
      refreshToken: extractRefreshCookie(res),
    };
  }

  beforeAll(async () => {
    const signupRes = await request(app)
      .post("/api/v1/auth/signup")
      .send({ email, password: oldPassword, fullName: "Password Change User" });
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

  it("signs out the other sessions and hands this browser a new session", async () => {
    const here = await login("Here/1.0", oldPassword);
    const elsewhere = await login("Elsewhere/1.0", oldPassword);
    expect(here.status).toBe(200);
    expect(elsewhere.status).toBe(200);

    const changeRes = await request(app)
      .post("/api/v1/users/me/change-password")
      .set("Authorization", `Bearer ${here.accessToken}`)
      .set("User-Agent", "Here/1.0")
      .send({ currentPassword: oldPassword, newPassword });
    expect(changeRes.status).toBe(200);

    const newAccessToken = changeRes.body.data.accessToken as string;
    const newRefreshToken = extractRefreshCookie(changeRes);
    expect(newAccessToken).toEqual(expect.any(String));
    expect(newRefreshToken).not.toBe("");
    expect(newRefreshToken).not.toBe(here.refreshToken);
    const cookie = (changeRes.headers["set-cookie"] as unknown as string[]).find((c) =>
      c.startsWith("refreshToken="),
    )!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Path=\/api\/v1\/auth/);
    expect(cookie).toMatch(/SameSite=Strict/i);

    // Every access token issued before the change is dead, this browser's old one too.
    for (const token of [here.accessToken, elsewhere.accessToken]) {
      const res = await request(app)
        .get("/api/v1/users/me")
        .set("Authorization", `Bearer ${token}`);
      expect(res.status).toBe(401);
    }

    // The new access token works and its session is the only one left, marked current.
    const sessionsRes = await request(app)
      .get("/api/v1/users/me/sessions")
      .set("Authorization", `Bearer ${newAccessToken}`);
    expect(sessionsRes.status).toBe(200);
    expect(sessionsRes.body.data.sessions).toHaveLength(1);
    expect(sessionsRes.body.data.sessions[0]).toMatchObject({
      userAgent: "Here/1.0",
      current: true,
    });

    // Re-entering the password counts as a fresh authentication.
    const claims = verifyAccessToken(newAccessToken);
    expect(claims.authMethod).toBe("password");
    expect(Date.now() - (claims.authTime ?? 0)).toBeLessThan(60_000);

    // Old refresh tokens are gone; the new one rotates.
    for (const token of [here.refreshToken, elsewhere.refreshToken]) {
      const res = await request(app)
        .post("/api/v1/auth/refresh")
        .set("Cookie", [`refreshToken=${token}`])
        .send();
      expect(res.status).toBe(401);
    }
    const refreshRes = await request(app)
      .post("/api/v1/auth/refresh")
      .set("Cookie", [`refreshToken=${newRefreshToken}`])
      .send();
    expect(refreshRes.status).toBe(200);

    // And the passwords swapped.
    expect((await login("Check/1.0", oldPassword)).status).toBe(401);
    expect((await login("Check/1.0", newPassword)).status).toBe(200);
  });

  it("changes nothing when the current password is wrong", async () => {
    const here = await login("Wrong/1.0", newPassword);
    const res = await request(app)
      .post("/api/v1/users/me/change-password")
      .set("Authorization", `Bearer ${here.accessToken}`)
      .send({ currentPassword: "NotThePassword1!", newPassword: "AnotherPassword789!" });
    expect(res.status).toBe(401);
    expect(res.headers["set-cookie"]).toBeUndefined();

    const stillValid = await request(app)
      .get("/api/v1/users/me")
      .set("Authorization", `Bearer ${here.accessToken}`);
    expect(stillValid.status).toBe(200);
  });
});
