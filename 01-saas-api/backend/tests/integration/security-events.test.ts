import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { pool } from "../../src/config/database";
import { redis } from "../../src/config/redis";
import { emailFingerprint } from "../../src/modules/security-events/security-event.service";
import { userService } from "../../src/modules/users/user.service";

interface EventRow {
  event_type: string;
  user_id: string | null;
  ip_address: string | null;
  user_agent: string | null;
  metadata: Record<string, unknown>;
}

function refreshCookie(res: request.Response): string {
  const cookies = ([] as string[]).concat(res.headers["set-cookie"] ?? []);
  const match = cookies.map((c) => /refreshToken=([^;]+)/.exec(c)).find(Boolean);
  if (!match) throw new Error("no refresh cookie");
  return decodeURIComponent(match[1]!);
}

describe("Account security event log", { timeout: 60000 }, () => {
  const password = "StrongPassword123!";
  const newPassword = "EvenStronger456!";
  const email = `secev_${Date.now()}@example.com`;
  const otherEmail = `secev_other_${Date.now()}@example.com`;
  let userId: string;
  let otherId: string;

  async function events(forUser: string): Promise<EventRow[]> {
    const res = await pool.query<EventRow>(
      `SELECT event_type, user_id, ip_address, user_agent, metadata
       FROM security_events WHERE user_id = $1 ORDER BY created_at, id`,
      [forUser],
    );
    return res.rows;
  }

  beforeAll(async () => {
    const [a, b] = await Promise.all([
      request(app)
        .post("/api/v1/auth/signup")
        .set("User-Agent", "secev-test/1.0")
        .send({ email, password, fullName: "Sec Ev" }),
      request(app)
        .post("/api/v1/auth/signup")
        .send({ email: otherEmail, password, fullName: "Other" }),
    ]);
    expect(a.status).toBe(201);
    userId = a.body.data.user.id as string;
    otherId = b.body.data.user.id as string;
  });

  beforeEach(async () => {
    const rlKeys = await redis.keys("rl:*");
    if (rlKeys.length > 0) await redis.del(...rlKeys);
  });

  afterAll(async () => {
    await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [[userId, otherId]]);
  });

  it("records sign-up, sign-in outcomes, password change and token reuse with request metadata", async () => {
    const unknown = `nobody_${Date.now()}@example.com`;
    expect(
      (await request(app).post("/api/v1/auth/login").send({ email: unknown, password })).status,
    ).toBe(401);
    expect(
      (await request(app).post("/api/v1/auth/login").send({ email, password: "WrongPassword1!" }))
        .status,
    ).toBe(401);

    const login = await request(app)
      .post("/api/v1/auth/login")
      .set("User-Agent", "secev-test/1.0")
      .send({ email, password });
    expect(login.status).toBe(200);
    const token = login.body.data.accessToken as string;
    const firstRefresh = refreshCookie(login);

    // Rotate once, then replay the old refresh token: reuse detection must be logged.
    const rotated = await request(app)
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: firstRefresh });
    expect(rotated.status).toBe(200);
    const replay = await request(app)
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: firstRefresh });
    expect(replay.status).toBe(401);
    expect(replay.body.code).toBe("TOKEN_REUSE_DETECTED");
    // Reuse kills the whole family, its access tokens included.
    const denied = await request(app)
      .get("/api/v1/users/me")
      .set("Authorization", `Bearer ${token}`);
    expect(denied.status).toBe(401);
    expect(denied.body.code).toBe("TOKEN_REVOKED");

    const relogin = await request(app).post("/api/v1/auth/login").send({ email, password });
    expect(relogin.status).toBe(200);
    const change = await request(app)
      .post("/api/v1/users/me/change-password")
      .set("Authorization", `Bearer ${relogin.body.data.accessToken as string}`)
      .send({ currentPassword: password, newPassword });
    expect(change.status).toBe(200);

    const rows = await events(userId);
    expect(rows.map((r) => r.event_type)).toEqual([
      "auth.signup",
      "auth.login_failed",
      "auth.login_succeeded",
      "auth.refresh_token_reuse_detected",
      "auth.login_succeeded",
      "auth.password_changed",
    ]);
    expect(rows[1]!.metadata).toEqual({ reason: "invalid_password" });
    expect(rows[2]!.metadata).toMatchObject({ authMethod: "password", mfaVerified: false });
    expect(rows[2]!.user_agent).toBe("secev-test/1.0");
    expect(rows.every((r) => r.ip_address !== null)).toBe(true);

    // Unknown email: no user, no address in clear
    const unknownRes = await pool.query<EventRow>(
      `SELECT event_type, user_id, metadata FROM security_events
       WHERE user_id IS NULL AND metadata->>'reason' = 'unknown_email'
       ORDER BY created_at DESC LIMIT 1`,
    );
    const unknownRow = unknownRes.rows[0]!;
    expect(JSON.stringify(unknownRow.metadata)).not.toContain("@");
    expect(unknownRow.metadata.emailSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("lets a user page through only their own events, newest first", async () => {
    const login = await request(app)
      .post("/api/v1/auth/login")
      .send({ email, password: newPassword });
    expect(login.status).toBe(200);
    const token = login.body.data.accessToken as string;

    const page1 = await request(app)
      .get("/api/v1/users/me/security-events?limit=2")
      .set("Authorization", `Bearer ${token}`);
    expect(page1.status).toBe(200);
    const items = page1.body.data.events as Array<{ eventType: string; createdAt: string }>;
    expect(items).toHaveLength(2);
    expect(items[0]!.eventType).toBe("auth.login_succeeded");
    expect(page1.body.data.pageInfo.hasNextPage).toBe(true);

    const page2 = await request(app)
      .get(
        `/api/v1/users/me/security-events?limit=100&cursor=${encodeURIComponent(
          page1.body.data.pageInfo.endCursor as string,
        )}`,
      )
      .set("Authorization", `Bearer ${token}`);
    expect(page2.status).toBe(200);
    const all = [...items, ...(page2.body.data.events as typeof items)];
    expect(all.map((e) => e.eventType)).toContain("auth.signup");
    // The other user's sign-up is never visible
    expect(all.filter((e) => e.eventType === "auth.signup")).toHaveLength(1);
  });

  it("records repeated unknown-email failures for one address only once per window", async () => {
    const ghost = `ghost_${Date.now()}@example.com`;
    for (let i = 0; i < 3; i++) {
      const res = await request(app)
        .post("/api/v1/auth/login")
        .send({ email: ghost, password: "WrongPassword123!" });
      expect(res.status).toBe(401);
    }
    const res = await pool.query<{ n: string }>(
      `SELECT count(*) AS n FROM security_events
       WHERE user_id IS NULL AND metadata->>'emailSha256' = $1`,
      [emailFingerprint(ghost)],
    );
    expect(Number(res.rows[0]!.n)).toBe(1);

    // Their short retention goes through its own narrow function.
    await expect(pool.query(`SELECT purge_unknown_email_login_failures(0, 10)`)).rejects.toThrow(
      /at least 1 day/,
    );
    const purge = await pool.query<{ n: number }>(
      `SELECT purge_unknown_email_login_failures(30, 10) AS n`,
    );
    expect(purge.rows[0]!.n).toBe(0); // nothing that old
  });

  it("is append-only for the runtime role; retention and GDPR go through narrow functions", async () => {
    await expect(
      pool.query(`UPDATE security_events SET event_type = 'x' WHERE user_id = $1`, [userId]),
    ).rejects.toThrow(/permission denied/);
    await expect(
      pool.query(`DELETE FROM security_events WHERE user_id = $1`, [userId]),
    ).rejects.toThrow(/permission denied/);

    await expect(pool.query(`SELECT purge_security_events(1, 10)`)).rejects.toThrow(
      /at least 30 days/,
    );
    const purge = await pool.query<{ n: number }>(`SELECT purge_security_events(365, 10) AS n`);
    expect(purge.rows[0]!.n).toBe(0); // nothing that old

    await userService.anonymizeAccount(userId);
    const rows = await events(userId);
    expect(rows.at(-1)!.event_type).toBe("account.anonymized");
    expect(rows.every((r) => r.ip_address === null && r.user_agent === null)).toBe(true);
  });
});
