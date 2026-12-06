import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/app";
import { pool, withTenantTransaction } from "../../src/config/database";
import { redis } from "../../src/config/redis";
import { auditService } from "../../src/modules/audit/audit.service";
import { outboxRelayService } from "../../src/services/outbox-relay.service";

interface AuditRow {
  action: string;
  actor_id: string | null;
  actor_type: string;
  resource_id: string | null;
  payload: Record<string, unknown>;
  ip_address: string | null;
}

/**
 * Every workspace-level security/admin action must leave a hash-chained audit entry
 * naming the real actor, with request metadata, and without secrets or raw PII.
 */
describe("Audit coverage for workspace security & admin actions", { timeout: 60000 }, () => {
  const password = "StrongPassword123!";
  const suffix = Date.now();
  const ownerEmail = `audit_owner_${suffix}@example.com`;
  const memberEmail = `audit_member_${suffix}@example.com`;

  let ownerId: string;
  let ownerToken: string;
  let memberId: string;
  let memberToken: string;
  let workspaceId: string;

  async function auditRows(): Promise<AuditRow[]> {
    await outboxRelayService.trigger();
    return withTenantTransaction(workspaceId, async (client) => {
      const res = await client.query<AuditRow>(
        `SELECT action, actor_id, actor_type, resource_id, payload, ip_address
         FROM audit_logs WHERE tenant_id = $1 ORDER BY seq`,
        [workspaceId],
      );
      return res.rows;
    });
  }

  function only(rows: AuditRow[], action: string): AuditRow {
    const matches = rows.filter((r) => r.action === action);
    expect(matches, `exactly one '${action}' entry`).toHaveLength(1);
    return matches[0]!;
  }

  beforeAll(async () => {
    const [o, m] = await Promise.all([
      request(app)
        .post("/api/v1/auth/signup")
        .send({ email: ownerEmail, password, fullName: "Audit Owner" }),
      request(app)
        .post("/api/v1/auth/signup")
        .send({ email: memberEmail, password, fullName: "Audit Member" }),
    ]);
    expect(o.status).toBe(201);
    expect(m.status).toBe(201);
    ownerId = o.body.data.user.id as string;
    ownerToken = o.body.data.accessToken as string;
    memberId = m.body.data.user.id as string;
    memberToken = m.body.data.accessToken as string;
    await pool.query("UPDATE users SET is_verified = TRUE WHERE id = $1", [memberId]);
  });

  beforeEach(async () => {
    const rlKeys = await redis.keys("rl:*");
    if (rlKeys.length > 0) await redis.del(...rlKeys);
  });

  afterAll(async () => {
    if (workspaceId) await pool.query("DELETE FROM tenants WHERE id = $1", [workspaceId]);
    await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [[ownerId, memberId]]);
  });

  it("records every admin action with the real actor, metadata, and no secrets", async () => {
    const asOwner = (r: request.Test) =>
      r.set("Authorization", `Bearer ${ownerToken}`).set("X-Tenant-ID", workspaceId);

    // Workspace lifecycle
    const ws = await request(app)
      .post("/api/v1/tenants")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ name: "Audit Co", slug: `audit-co-${suffix}` });
    expect(ws.status).toBe(201);
    workspaceId = ws.body.data.tenant.id as string;

    expect(
      (
        await asOwner(request(app).patch(`/api/v1/tenants/${workspaceId}`)).send({
          name: "Audit Co 2",
        })
      ).status,
    ).toBe(200);

    // Invitations: one revoked, one accepted
    const strayInvite = await asOwner(
      request(app).post(`/api/v1/tenants/${workspaceId}/invitations`),
    ).send({ email: `stray_${suffix}@example.com`, role: "VIEWER" });
    expect(strayInvite.status).toBe(201);
    const strayInviteId = strayInvite.body.data.invitation.id as string;
    expect(
      (
        await asOwner(
          request(app).delete(`/api/v1/tenants/${workspaceId}/invitations/${strayInviteId}`),
        )
      ).status,
    ).toBe(204);

    const invite = await asOwner(
      request(app).post(`/api/v1/tenants/${workspaceId}/invitations`),
    ).send({ email: memberEmail, role: "MEMBER" });
    expect(invite.status).toBe(201);
    const accept = await request(app)
      .post(`/api/v1/invitations/${invite.body.data.inviteToken as string}/accept`)
      .set("Authorization", `Bearer ${memberToken}`);
    expect(accept.status).toBe(200);

    expect(
      (
        await asOwner(
          request(app).patch(`/api/v1/tenants/${workspaceId}/members/${memberId}`),
        ).send({
          role: "ADMIN",
        })
      ).status,
    ).toBe(200);

    // PAT minted by the owner, then used to create a project (actor_type must be 'pat')
    const pat = await asOwner(request(app).post("/api/v1/pats")).send({
      name: "CI token",
      scopes: ["projects:write", "projects:read"],
    });
    expect(pat.status).toBe(201);
    const patId = pat.body.data.pat?.id ?? pat.body.data.id;
    const rawPat = (pat.body.data.pat?.rawToken ?? pat.body.data.rawToken) as string;

    const project = await request(app)
      .post("/api/v1/projects")
      .set("Authorization", `Bearer ${rawPat}`)
      .send({ name: "Audited Project", key: `AU${String(suffix).slice(-4)}` });
    expect(project.status).toBe(201);
    const projectId = project.body.data.project.id as string;

    // Project membership & status
    expect(
      (
        await asOwner(request(app).post(`/api/v1/projects/${projectId}/members`)).send({
          userId: memberId,
          role: "CONTRIBUTOR",
        })
      ).status,
    ).toBe(201);
    expect(
      (await asOwner(request(app).delete(`/api/v1/projects/${projectId}/members/${memberId}`)))
        .status,
    ).toBe(204);
    expect((await asOwner(request(app).post(`/api/v1/projects/${projectId}/archive`))).status).toBe(
      200,
    );
    expect(
      (await asOwner(request(app).post(`/api/v1/projects/${projectId}/unarchive`))).status,
    ).toBe(200);

    // Custom field definition
    const field = await asOwner(request(app).post("/api/v1/custom-fields")).send({
      name: "Severity",
      fieldKey: "severity",
      fieldType: "TEXT",
    });
    expect(field.status).toBe(201);
    const fieldId = field.body.data.customField.id as string;
    expect((await asOwner(request(app).delete(`/api/v1/custom-fields/${fieldId}`))).status).toBe(
      204,
    );

    // Trash: delete and restore the project
    expect((await asOwner(request(app).delete(`/api/v1/projects/${projectId}`))).status).toBe(204);
    expect((await asOwner(request(app).post(`/api/v1/trash/${projectId}/restore`))).status).toBe(
      200,
    );

    expect((await asOwner(request(app).delete(`/api/v1/pats/${patId}`))).status).toBe(204);

    // Ownership moves to the member, who then removes the former owner
    expect(
      (
        await asOwner(request(app).post(`/api/v1/tenants/${workspaceId}/transfer-ownership`)).send({
          newOwnerId: memberId,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await request(app)
          .delete(`/api/v1/tenants/${workspaceId}/members/${ownerId}`)
          .set("Authorization", `Bearer ${memberToken}`)
          .set("X-Tenant-ID", workspaceId)
      ).status,
    ).toBe(204);

    const rows = await auditRows();

    expect(only(rows, "workspace.created").actor_id).toBe(ownerId);
    expect(only(rows, "workspace.updated").payload).toEqual({ updates: { name: "Audit Co 2" } });

    // Invitations never store the invitee's email in clear
    for (const action of ["invitation.created", "invitation.revoked"]) {
      for (const row of rows.filter((r) => r.action === action)) {
        expect(JSON.stringify(row.payload)).not.toContain("@");
        expect(row.payload.emailSha256).toMatch(/^[0-9a-f]{64}$/);
      }
    }
    expect(rows.filter((r) => r.action === "invitation.created")).toHaveLength(2);
    expect(only(rows, "invitation.revoked").resource_id).toBe(strayInviteId);

    const joined = only(rows, "member.joined");
    expect(joined.actor_id).toBe(memberId);
    expect(joined.payload.role).toBe("MEMBER");

    expect(only(rows, "member.role_changed").payload).toEqual({ from: "MEMBER", to: "ADMIN" });

    const patCreated = only(rows, "pat.created");
    expect(patCreated.payload.scopes).toEqual(["projects:write", "projects:read"]);
    expect(JSON.stringify(patCreated.payload)).not.toContain(rawPat);
    expect(only(rows, "pat.revoked").actor_id).toBe(ownerId);

    const projectCreated = only(rows, "project.created");
    expect(projectCreated.actor_type).toBe("pat");
    expect(projectCreated.actor_id).toBe(ownerId);

    expect(only(rows, "project.member_added").payload).toEqual({
      userId: memberId,
      role: "CONTRIBUTOR",
    });
    expect(only(rows, "project.member_removed").payload).toEqual({ userId: memberId });
    only(rows, "project.archived");
    only(rows, "project.unarchived");
    only(rows, "project.deleted");
    expect(only(rows, "project.restored").actor_id).toBe(ownerId);
    only(rows, "custom_field.created");
    only(rows, "custom_field.deleted");

    expect(only(rows, "workspace.ownership_transferred").payload).toEqual({
      from: ownerId,
      to: memberId,
    });
    const removed = only(rows, "member.removed");
    expect(removed.actor_id).toBe(memberId);
    expect(removed.resource_id).toBe(ownerId);
    expect(removed.payload.previousRole).toBe("ADMIN");

    // IP is never stored in the immutable audit log (GDPR erasure couldn't remove it)
    expect(rows.every((r) => r.ip_address === null)).toBe(true);

    // And the chain still verifies end to end
    const verification = await auditService.verifyChain(workspaceId);
    expect(verification).toEqual({ isValid: true, totalEntries: rows.length });
  });
});
