import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { pool } from "../../src/config/database";
import { redis } from "../../src/config/redis";

describe("Sprint 3: Workspaces, Cryptographic Invites & Anti-Orphaning", { timeout: 30000 }, () => {
  const password = "StrongPassword123!";
  const ownerEmail = `s3_owner_${Date.now()}@example.com`;
  const inviteeEmail = `s3_invitee_${Date.now()}@example.com`;
  const attackerEmail = `s3_attacker_${Date.now()}@example.com`;

  let ownerId: string;
  let ownerToken: string;
  let inviteeId: string;
  let inviteeToken: string;
  let attackerId: string;
  let attackerToken: string;
  let workspaceId: string;

  beforeAll(async () => {
    const [r1, r2, r3] = await Promise.all([
      request(app).post("/api/v1/auth/signup").send({
        email: ownerEmail,
        password,
        fullName: "Workspace Owner",
      }),
      request(app).post("/api/v1/auth/signup").send({
        email: inviteeEmail,
        password,
        fullName: "Invited Member",
      }),
      request(app).post("/api/v1/auth/signup").send({
        email: attackerEmail,
        password,
        fullName: "Wrong Account",
      }),
    ]);

    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    expect(r3.status).toBe(201);

    ownerId = r1.body.data.user.id as string;
    ownerToken = r1.body.data.accessToken as string;
    inviteeId = r2.body.data.user.id as string;
    inviteeToken = r2.body.data.accessToken as string;
    attackerId = r3.body.data.user.id as string;
    attackerToken = r3.body.data.accessToken as string;
  });

  beforeEach(async () => {
    const rlKeys = await redis.keys("rl:auth:*");
    if (rlKeys.length > 0) await redis.del(...rlKeys);
  });

  afterAll(async () => {
    if (workspaceId) {
      await pool.query("DELETE FROM tenants WHERE id = $1", [workspaceId]);
    }
    await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [
      [ownerId, inviteeId, attackerId],
    ]);
  });

  it("provisions workspace, creates hashed invite, blocks wrong-email accept, and accepts validly", async () => {
    // 1. Create workspace
    const createRes = await request(app)
      .post("/api/v1/tenants")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({
        name: "Acme Engineering",
        slug: `acme-eng-${Date.now()}`,
      });
    expect(createRes.status).toBe(201);
    workspaceId = createRes.body.data.tenant.id as string;

    // 2. List & get workspace
    const listRes = await request(app)
      .get("/api/v1/tenants")
      .set("Authorization", `Bearer ${ownerToken}`);
    expect(listRes.status).toBe(200);
    expect(
      (listRes.body.data.tenants as Array<{ id: string; role: string }>).some(
        (t) => t.id === workspaceId && t.role === "OWNER",
      ),
    ).toBe(true);

    // 3. Create invitation
    const inviteRes = await request(app)
      .post(`/api/v1/tenants/${workspaceId}/invitations`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ email: inviteeEmail, role: "MEMBER" });
    expect(inviteRes.status).toBe(201);
    const rawInviteToken = inviteRes.body.data.inviteToken as string;

    // 4. Public preview works
    const previewRes = await request(app).get(`/api/v1/invitations/${rawInviteToken}`);
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.data.invitation.tenantName).toBe("Acme Engineering");

    // 5. Cross-account acceptance is blocked (403 INVITATION_EMAIL_MISMATCH)
    const wrongUserAccept = await request(app)
      .post(`/api/v1/invitations/${rawInviteToken}/accept`)
      .set("Authorization", `Bearer ${attackerToken}`);
    expect(wrongUserAccept.status).toBe(403);
    expect(wrongUserAccept.body.code).toBe("INVITATION_EMAIL_MISMATCH");

    // 6. An unverified account cannot accept, even with the matching email
    const unverifiedAccept = await request(app)
      .post(`/api/v1/invitations/${rawInviteToken}/accept`)
      .set("Authorization", `Bearer ${inviteeToken}`);
    expect(unverifiedAccept.status).toBe(403);
    expect(unverifiedAccept.body.code).toBe("EMAIL_NOT_VERIFIED");

    // 7. Once the invitee has verified their email, they accept; replay is blocked
    await pool.query("UPDATE users SET is_verified = TRUE WHERE id = $1", [inviteeId]);
    const acceptRes = await request(app)
      .post(`/api/v1/invitations/${rawInviteToken}/accept`)
      .set("Authorization", `Bearer ${inviteeToken}`);
    expect(acceptRes.status).toBe(200);
    expect(acceptRes.body.data.role).toBe("MEMBER");

    const replayAccept = await request(app)
      .post(`/api/v1/invitations/${rawInviteToken}/accept`)
      .set("Authorization", `Bearer ${inviteeToken}`);
    expect(replayAccept.status).toBe(400);
    expect(replayAccept.body.code).toBe("INVALID_INVITATION");
  });

  it("enforces last-OWNER invariant under concurrency and supports atomic ownership transfer", async () => {
    // 1. Single OWNER cannot demote or remove themselves
    const demoteSelf = await request(app)
      .patch(`/api/v1/tenants/${workspaceId}/members/${ownerId}`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ role: "ADMIN" });
    expect(demoteSelf.status).toBe(409);
    expect(demoteSelf.body.code).toBe("LAST_OWNER_REQUIRED");

    const removeSelf = await request(app)
      .delete(`/api/v1/tenants/${workspaceId}/members/${ownerId}`)
      .set("Authorization", `Bearer ${ownerToken}`);
    expect(removeSelf.status).toBe(409);
    expect(removeSelf.body.code).toBe("LAST_OWNER_REQUIRED");

    // 2. Promote invitee to OWNER (now 2 owners), then race two concurrent demotions
    const promoteRes = await request(app)
      .patch(`/api/v1/tenants/${workspaceId}/members/${inviteeId}`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ role: "OWNER" });
    expect(promoteRes.status).toBe(200);

    const [demote1, demote2] = await Promise.all([
      request(app)
        .patch(`/api/v1/tenants/${workspaceId}/members/${ownerId}`)
        .set("Authorization", `Bearer ${inviteeToken}`)
        .send({ role: "MEMBER" }),
      request(app)
        .patch(`/api/v1/tenants/${workspaceId}/members/${inviteeId}`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({ role: "MEMBER" }),
    ]);

    const statuses = [demote1.status, demote2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    // 3. Whichever owner survived can transfer ownership back to the other
    const membersRes = await request(app)
      .get(`/api/v1/tenants/${workspaceId}/members`)
      .set("Authorization", `Bearer ${ownerToken}`);
    const members = membersRes.body.data.members as Array<{ user_id: string; role: string }>;
    const currentOwner = members.find((m) => m.role === "OWNER")!;
    const otherMember = members.find((m) => m.user_id !== currentOwner.user_id)!;
    const currentOwnerToken = currentOwner.user_id === ownerId ? ownerToken : inviteeToken;

    const transferRes = await request(app)
      .post(`/api/v1/tenants/${workspaceId}/transfer-ownership`)
      .set("Authorization", `Bearer ${currentOwnerToken}`)
      .send({ newOwnerId: otherMember.user_id });
    expect(transferRes.status).toBe(200);
  });
});
