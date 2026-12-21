import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { pool, withTenantTransaction } from "../../src/config/database";
import { redis } from "../../src/config/redis";
import { notificationWorker } from "../../src/jobs/worker";
import { emailService } from "../../src/services/email.service";
import { outboxRelayService } from "../../src/services/outbox-relay.service";

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 8000,
  intervalMs = 50,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

/**
 * Invitations are emailed through the outbox and worker. The outbox payload carries only
 * ids and the encrypted token; the worker reads the address at send time and skips
 * invitations that are no longer pending.
 */
describe("Workspace invitation emails", { timeout: 30000 }, () => {
  const password = "StrongPassword123!";
  const suffix = Date.now();
  const ownerEmail = `invmail_owner_${suffix}@example.com`;
  const inviteeEmail = `invmail_invitee_${suffix}@example.com`;
  const revokedEmail = `invmail_revoked_${suffix}@example.com`;

  let ownerId: string;
  let ownerToken: string;
  let inviteeId: string;
  let inviteeToken: string;
  let workspaceId: string;

  beforeAll(async () => {
    if (notificationWorker.isPaused()) notificationWorker.resume();
    const owner = await request(app)
      .post("/api/v1/auth/signup")
      .send({ email: ownerEmail, password, fullName: "Grace Owner" });
    ownerId = owner.body.data.user.id;
    ownerToken = owner.body.data.accessToken;
    const invitee = await request(app)
      .post("/api/v1/auth/signup")
      .send({ email: inviteeEmail, password, fullName: "Ada Invitee" });
    inviteeId = invitee.body.data.user.id;
    inviteeToken = invitee.body.data.accessToken;
    await pool.query("UPDATE users SET is_verified = TRUE WHERE id = $1", [inviteeId]);

    const ws = await request(app)
      .post("/api/v1/tenants")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ name: "Invite Mail Co", slug: `invite-mail-${suffix}` });
    expect(ws.status).toBe(201);
    workspaceId = ws.body.data.tenant.id;
  });

  beforeEach(async () => {
    emailService.clearSentEmails();
    const rlKeys = await redis.keys("rl:*");
    if (rlKeys.length > 0) await redis.del(...rlKeys);
  });

  afterAll(async () => {
    await pool.query("DELETE FROM tenants WHERE id = $1", [workspaceId]);
    await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [[ownerId, inviteeId]]);
  });

  it("emails the invitee a working accept link, with no PII in the outbox", async () => {
    const created = await request(app)
      .post(`/api/v1/tenants/${workspaceId}/invitations`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ email: inviteeEmail, role: "MEMBER" });
    expect(created.status).toBe(201);
    const invitationId = created.body.data.invitation.id as string;

    const outbox = await pool.query<{ payload: Record<string, unknown> }>(
      `SELECT payload FROM outbox_events
       WHERE event_type = 'job.workspace_invitation' AND payload->>'invitationId' = $1`,
      [invitationId],
    );
    expect(outbox.rows).toHaveLength(1);
    const stored = JSON.stringify(outbox.rows[0]!.payload);
    expect(stored).not.toContain(inviteeEmail);
    expect(stored).not.toContain(created.body.data.inviteToken);

    await outboxRelayService.processBatch();
    await waitFor(() =>
      emailService
        .getSentEmails()
        .some((e) => e.template === "workspace-invitation" && e.to === inviteeEmail),
    );
    const sent = emailService
      .getSentEmails()
      .find((e) => e.template === "workspace-invitation" && e.to === inviteeEmail)!;

    expect(sent.subject).toContain("Grace Owner invited you to join Invite Mail Co");
    const token = sent.payload.token as string;
    expect(token).toBe(created.body.data.inviteToken);
    expect(sent.html).toContain(`/invitations/${encodeURIComponent(token)}`);
    expect(sent.text).toContain("as Member");

    // The emailed token actually works.
    const accept = await request(app)
      .post(`/api/v1/invitations/${token}/accept`)
      .set("Authorization", `Bearer ${inviteeToken}`);
    expect(accept.status).toBe(200);
  });

  it("an existing member accepting a new invitation keeps their role and isn't logged as a join", async () => {
    // The previous test made the invitee a MEMBER. Inviting a member is refused, so this
    // covers an invitation created before they joined: lift the membership, invite them as
    // ADMIN, then put the membership back before they accept.
    const refused = await request(app)
      .post(`/api/v1/tenants/${workspaceId}/invitations`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ email: inviteeEmail, role: "ADMIN" });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("INVITEE_ALREADY_MEMBER");

    await withTenantTransaction(workspaceId, (client) =>
      client.query(`DELETE FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`, [
        workspaceId,
        inviteeId,
      ]),
    );
    const created = await request(app)
      .post(`/api/v1/tenants/${workspaceId}/invitations`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ email: inviteeEmail, role: "ADMIN" });
    expect(created.status).toBe(201);
    const invitationId = created.body.data.invitation.id as string;
    await withTenantTransaction(workspaceId, (client) =>
      client.query(
        `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
        [workspaceId, inviteeId],
      ),
    );

    const accept = await request(app)
      .post(`/api/v1/invitations/${created.body.data.inviteToken}/accept`)
      .set("Authorization", `Bearer ${inviteeToken}`);
    expect(accept.status).toBe(200);
    expect(accept.body.data.role).toBe("MEMBER");

    const readAudit = () =>
      withTenantTransaction(workspaceId, async (client) => {
        const res = await client.query<{ action: string; payload: Record<string, unknown> }>(
          `SELECT action, payload FROM audit_logs
           WHERE tenant_id = $1 AND payload->>'invitationId' = $2`,
          [workspaceId, invitationId],
        );
        return res.rows;
      });
    // The audit entry is appended by the outbox relay, after the request returns.
    await waitFor(async () => {
      await outboxRelayService.trigger();
      return (await readAudit()).length > 0;
    });
    const rows = await readAudit();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.action).toBe("invitation.accepted_existing_member");
    expect(rows[0]!.payload).toMatchObject({ currentRole: "MEMBER", invitedRole: "ADMIN" });

    const member = await withTenantTransaction(workspaceId, async (client) =>
      client.query<{ role: string }>(
        `SELECT role FROM tenant_members WHERE tenant_id = $1 AND user_id = $2`,
        [workspaceId, inviteeId],
      ),
    );
    expect(member.rows[0]!.role).toBe("MEMBER");
  });

  it("does not email an invitation that was revoked before the worker ran", async () => {
    // Hold the worker so it can't pick the job up between create and revoke.
    await notificationWorker.pause();
    const created = await request(app)
      .post(`/api/v1/tenants/${workspaceId}/invitations`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ email: revokedEmail, role: "VIEWER" });
    expect(created.status).toBe(201);
    const invitationId = created.body.data.invitation.id as string;

    const revoked = await request(app)
      .delete(`/api/v1/tenants/${workspaceId}/invitations/${invitationId}`)
      .set("Authorization", `Bearer ${ownerToken}`);
    expect(revoked.status).toBe(204);
    notificationWorker.resume();

    await outboxRelayService.processBatch();
    // Wait until the job has been consumed, then confirm nothing was sent.
    await waitFor(async () => {
      const res = await pool.query<{ status: string }>(
        `SELECT status FROM outbox_events
         WHERE event_type = 'job.workspace_invitation' AND payload->>'invitationId' = $1`,
        [invitationId],
      );
      return res.rows[0]?.status === "PROCESSED";
    });
    await waitFor(async () => (await notificationWorker.isRunning()) === true);
    await new Promise((r) => setTimeout(r, 500));
    expect(emailService.getSentEmails().some((e) => e.to === revokedEmail)).toBe(false);
  });
});
