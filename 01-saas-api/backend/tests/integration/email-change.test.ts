import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { pool } from "../../src/config/database";
import { redis } from "../../src/config/redis";
import { notificationWorker } from "../../src/jobs/worker";
import { emailService } from "../../src/services/email.service";
import { outboxRelayService } from "../../src/services/outbox-relay.service";

async function waitFor(predicate: () => boolean, timeoutMs = 8000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    await outboxRelayService.processBatch();
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

const sent = (template: string, to: string) =>
  emailService.getSentEmails().filter((e) => e.template === template && e.to === to);

describe("Changing the account email", { timeout: 30000 }, () => {
  const stamp = Date.now();
  const password = "StrongPassword123!";
  const oldEmail = `change_old_${stamp}@example.com`;
  const newEmail = `change_new_${stamp}@example.com`;
  const otherEmail = `change_other_${stamp}@example.com`;
  const userIds: string[] = [];
  let token: string;

  beforeAll(async () => {
    if (notificationWorker.isPaused()) notificationWorker.resume();
    for (const email of [oldEmail, otherEmail]) {
      const res = await request(app)
        .post("/api/v1/auth/signup")
        .send({ email, password, fullName: "Change Person" });
      expect(res.status).toBe(201);
      userIds.push(res.body.data.user.id as string);
      if (email === oldEmail) token = res.body.data.accessToken as string;
    }
  });

  beforeEach(async () => {
    emailService.clearSentEmails();
    const rlKeys = await redis.keys("rl:*");
    if (rlKeys.length > 0) await redis.del(...rlKeys);
  });

  afterAll(async () => {
    await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [userIds]);
  });

  const requestChange = (body: object) =>
    request(app).post("/api/v1/users/me/email").set("Authorization", `Bearer ${token}`).send(body);

  it("needs the password, a new address, and one nobody uses", async () => {
    expect((await requestChange({ newEmail })).status).toBe(403);
    expect((await requestChange({ newEmail, currentPassword: "wrong" })).status).toBe(401);
    const same = await requestChange({
      newEmail: oldEmail.toUpperCase(),
      currentPassword: password,
    });
    expect(same.status).toBe(400);
    expect(same.body.code).toBe("EMAIL_UNCHANGED");
    const taken = await requestChange({ newEmail: otherEmail, currentPassword: password });
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe("EMAIL_ALREADY_IN_USE");
  });

  it("sends a link to the new address and a notice to the old, then changes on confirm", async () => {
    const first = await requestChange({ newEmail, currentPassword: password });
    expect(first.status).toBe(202);
    expect(first.body.data).toEqual({ pendingEmail: newEmail });
    // Wait for both of this request's emails before clearing, or a late notice to the old
    // address would be counted with the second request's.
    await waitFor(
      () =>
        sent("email-change-confirm", newEmail).length === 1 &&
        sent("email-change-notice", oldEmail).length === 1,
    );
    const staleToken = sent("email-change-confirm", newEmail)[0]!.payload.token as string;

    // Asking again cancels the first link.
    emailService.clearSentEmails();
    expect((await requestChange({ newEmail, currentPassword: password })).status).toBe(202);
    await waitFor(
      () =>
        sent("email-change-confirm", newEmail).length === 1 &&
        sent("email-change-notice", oldEmail).length === 1,
    );
    const mail = sent("email-change-confirm", newEmail)[0]!;
    const linkToken = mail.payload.token as string;
    expect(mail.html).toContain(`/confirm-email-change?token=${encodeURIComponent(linkToken)}`);
    expect(sent("email-change-notice", oldEmail)[0]!.payload.stage).toBe("requested");
    // The notice doesn't reveal the new address.
    expect(sent("email-change-notice", oldEmail)[0]!.html).not.toContain(newEmail);

    // Nothing changed yet.
    const before = await request(app)
      .get("/api/v1/users/me")
      .set("Authorization", `Bearer ${token}`);
    expect(before.body.data.user.email).toBe(oldEmail);
    // The profile says which address is waiting, so any device can show it.
    expect(before.body.data.user.pendingEmail).toBe(newEmail);

    const stale = await request(app)
      .post("/api/v1/auth/email-change/confirm")
      .send({ token: staleToken });
    expect(stale.status).toBe(400);
    expect(stale.body.code).toBe("INVALID_EMAIL_CHANGE_TOKEN");

    emailService.clearSentEmails();
    const confirmed = await request(app)
      .post("/api/v1/auth/email-change/confirm")
      .send({ token: linkToken });
    expect(confirmed.status).toBe(200);
    await waitFor(() => sent("email-change-notice", oldEmail).length === 1);
    expect(sent("email-change-notice", oldEmail)[0]!.payload.stage).toBe("completed");

    // Single use.
    const replay = await request(app)
      .post("/api/v1/auth/email-change/confirm")
      .send({ token: linkToken });
    expect(replay.status).toBe(400);

    // The old access token is retired (it carries the old email); signing in works with
    // the new address only.
    const oldToken = await request(app)
      .get("/api/v1/users/me")
      .set("Authorization", `Bearer ${token}`);
    expect(oldToken.status).toBe(401);
    const login = await request(app).post("/api/v1/auth/login").send({ email: newEmail, password });
    expect(login.status).toBe(200);
    expect(login.body.data.user).toMatchObject({ email: newEmail, isVerified: true });
    expect(
      (await request(app).post("/api/v1/auth/login").send({ email: oldEmail, password })).status,
    ).toBe(401);
    token = login.body.data.accessToken as string;
    const after = await request(app)
      .get("/api/v1/users/me")
      .set("Authorization", `Bearer ${token}`);
    expect(after.body.data.user.pendingEmail).toBeNull();

    const events = await request(app)
      .get("/api/v1/users/me/security-events")
      .set("Authorization", `Bearer ${token}`);
    const types = (events.body.data.events as Array<{ eventType: string }>).map((e) => e.eventType);
    expect(types).toEqual(
      expect.arrayContaining(["auth.email_change_requested", "auth.email_changed"]),
    );
  });

  it("refuses the link when someone took the address in the meantime", async () => {
    const target = `change_race_${stamp}@example.com`;
    expect((await requestChange({ newEmail: target, currentPassword: password })).status).toBe(202);
    await waitFor(() => sent("email-change-confirm", target).length === 1);
    const linkToken = sent("email-change-confirm", target)[0]!.payload.token as string;

    const squatter = await request(app)
      .post("/api/v1/auth/signup")
      .send({ email: target, password, fullName: "Squatter" });
    expect(squatter.status).toBe(201);
    userIds.push(squatter.body.data.user.id as string);

    const res = await request(app)
      .post("/api/v1/auth/email-change/confirm")
      .send({ token: linkToken });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("EMAIL_ALREADY_IN_USE");
  });
});
