import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { pool } from "../../src/config/database";
import { authTokenAad, decryptSecret } from "../../src/lib/envelope-encryption";

// Found on staging: signup sent only the welcome email, whose text points to "the separate
// email we sent you" for verification. Signup must queue the verification email itself.
describe("Signup queues the verification email", () => {
  const email = `signup_verify_${Date.now()}@example.com`;
  let userId: string | undefined;

  afterAll(async () => {
    if (userId) await pool.query("DELETE FROM users WHERE id = $1", [userId]);
  });

  it("queues welcome + verification emails, and the queued token verifies the account", async () => {
    const signup = await request(app)
      .post("/api/v1/auth/signup")
      .send({ email, password: "StrongPassword123!", fullName: "Signup Verify" });
    expect(signup.status).toBe(201);
    userId = signup.body.data.user.id as string;

    const outbox = await pool.query<{ event_type: string; payload: Record<string, unknown> }>(
      `SELECT event_type, payload FROM outbox_events
       WHERE payload->>'userId' = $1 AND event_type IN ('job.welcome_email', 'job.email_verification')`,
      [userId],
    );
    const types = outbox.rows.map((r) => r.event_type).sort();
    expect(types).toEqual(["job.email_verification", "job.welcome_email"]);

    // The raw token is only ever stored encrypted in the outbox payload.
    const verification = outbox.rows.find((r) => r.event_type === "job.email_verification")!;
    const envelope = verification.payload.tokenEnvelope as string;
    const rawToken = decryptSecret(envelope, authTokenAad(userId));
    expect(JSON.stringify(verification.payload)).not.toContain(rawToken);

    const verified = await request(app).post("/api/v1/auth/verify-email").send({ token: rawToken });
    expect(verified.status).toBe(200);

    const user = await pool.query<{ is_verified: boolean }>(
      "SELECT is_verified FROM users WHERE id = $1",
      [userId],
    );
    expect(user.rows[0]!.is_verified).toBe(true);
  });
});
