import { type PoolClient } from "pg";
import crypto from "crypto";
import { uuidv7 } from "uuidv7";
import { withTransaction } from "../../config/database";
import { logger } from "../../config/logger";
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from "../../lib/apiError";
import { invalidateCache, patCacheKey, tenantMembershipCacheKey } from "../../lib/cache";
import { generateOpaqueToken, hashToken } from "../../lib/crypto";
import { type TenantRole } from "../../types/express";
import { tenantRepository } from "./tenant.repository";
import {
  toInvitationResponse,
  toMemberResponse,
  toWorkspaceResponse,
  toWorkspaceSummaryResponse,
  toWorkspaceWithRoleResponse,
} from "./tenant.mappers";
import { userRepository } from "../users/user.repository";
import { auditService } from "../audit/audit.service";
import { outboxRelayService } from "../../services/outbox-relay.service";
import { outboxRepository } from "../outbox/outbox.repository";
import { encryptSecret, inviteTokenAad } from "../../lib/envelope-encryption";
import { getCorrelationId } from "../../lib/context";
import {
  type CreateInvitationInput,
  type CreateTenantInput,
  type UpdateSecurityPolicyInput,
  type UpdateTenantInput,
} from "./tenant.schema";

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

/**
 * Audit entries are immutable and outlive GDPR erasure, so they never store an
 * invitee's email in clear: a SHA-256 of the normalised address still lets an
 * investigator match an entry to a known address.
 */
function emailFingerprint(email: string): string {
  return crypto.createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

/**
 * The invitation email, committed atomically with the change that needs it. The payload holds
 * only ids and the encrypted token; the worker reads the address and names at send time.
 */
async function enqueueInvitationEmail(
  client: PoolClient,
  tenantId: string,
  actorId: string,
  invitationId: string,
  rawToken: string,
): Promise<void> {
  await outboxRepository.insert(
    {
      eventType: "job.workspace_invitation",
      tenantId,
      payload: {
        correlationId: getCorrelationId() ?? invitationId,
        tenantId,
        actorId,
        enqueuedAt: new Date().toISOString(),
        invitationId,
        tokenEnvelope: encryptSecret(rawToken, inviteTokenAad(invitationId)),
      },
    },
    client,
  );
}

export class TenantService {
  /**
   * Drops the member's cached tenant lookup AND cached PAT lookups (the PAT cache row
   * carries `tenant_role`, so a demoted/removed member's tokens must be re-resolved).
   */
  private async invalidateMemberAccess(
    tenantId: string,
    userId: string,
    patTokenHashes?: string[],
  ): Promise<void> {
    const hashes = patTokenHashes ?? (await tenantRepository.listMemberPatHashes(tenantId, userId));
    await Promise.all([
      invalidateCache(tenantMembershipCacheKey(tenantId, userId)),
      ...hashes.map((h) => invalidateCache(patCacheKey(h))),
    ]);
  }

  async createWorkspace(userId: string, input: CreateTenantInput) {
    const tenant = await withTransaction(async (client) => {
      const created = await tenantRepository.createWorkspace(
        {
          id: uuidv7(),
          name: input.name,
          slug: input.slug,
          avatarUrl: input.avatarUrl,
          ownerUserId: userId,
        },
        client,
      );
      await auditService.recordInTransaction(client, {
        tenantId: created.id,
        actorId: userId,
        action: "workspace.created",
        resourceType: "workspace",
        resourceId: created.id,
        payload: { name: created.name, slug: created.slug },
      });
      return created;
    });
    outboxRelayService.kick();
    logger.info({ tenantId: tenant.id, userId, slug: tenant.slug }, "Workspace created");
    return toWorkspaceResponse(tenant);
  }

  async listWorkspaces(userId: string) {
    const records = await tenantRepository.listForUser(userId);
    return records.map(toWorkspaceWithRoleResponse);
  }

  async getWorkspace(tenantId: string) {
    const summary = await tenantRepository.getSummary(tenantId);
    if (!summary) {
      throw new NotFoundError("Workspace not found", "TENANT_NOT_FOUND");
    }
    return toWorkspaceSummaryResponse(summary);
  }

  async updateWorkspace(tenantId: string, input: UpdateTenantInput, actorId: string | null) {
    const updated = await tenantRepository.updateTenant(tenantId, input, (client) =>
      auditService.recordInTransaction(client, {
        tenantId,
        actorId,
        action: "workspace.updated",
        resourceType: "workspace",
        resourceId: tenantId,
        payload: { updates: input },
      }),
    );
    outboxRelayService.kick();
    if (!updated) {
      throw new NotFoundError("Workspace not found", "TENANT_NOT_FOUND");
    }
    return toWorkspaceResponse(updated);
  }

  /**
   * Owners change the workspace's sign-in policy. Refused when the result would shut out the
   * owner making the change from this very session (2FA not passed, not signed in with SSO,
   * or an email domain the list leaves out): they could then never undo it.
   */
  async updateSecurityPolicy(
    tenantId: string,
    input: UpdateSecurityPolicyInput,
    actor: { id: string; email: string; mfaVerified: boolean; authMethod: string | undefined },
  ) {
    const updated = await tenantRepository.updateSecurityPolicy(
      tenantId,
      input,
      async (client, before, after) => {
        if (after.enforce_2fa && !actor.mfaVerified) {
          throw new ConflictError(
            "Turn on two-step verification for your account and sign in with it before requiring it for everyone.",
            "POLICY_WOULD_LOCK_YOU_OUT",
            { reason: "2fa" },
          );
        }
        if (after.sso_required) {
          if (actor.authMethod !== "oidc") {
            throw new ConflictError(
              "Sign in with single sign-on before requiring it for everyone.",
              "POLICY_WOULD_LOCK_YOU_OUT",
              { reason: "sso" },
            );
          }
          const domain = actor.email.split("@")[1]?.toLowerCase();
          if (
            after.allowed_sso_domains.length > 0 &&
            !after.allowed_sso_domains.includes(domain ?? "")
          ) {
            throw new ConflictError(
              `The allowed domains must include your own (${domain ?? "unknown"}).`,
              "POLICY_WOULD_LOCK_YOU_OUT",
              { reason: "domain" },
            );
          }
        }
        await auditService.recordInTransaction(client, {
          tenantId,
          actorId: actor.id,
          action: "workspace.security_policy_updated",
          resourceType: "workspace",
          resourceId: tenantId,
          payload: {
            before: {
              enforce2fa: before.enforce_2fa,
              ssoRequired: before.sso_required,
              allowedSsoDomains: before.allowed_sso_domains,
              membersCanCreateTokens: before.members_can_create_tokens,
            },
            after: {
              enforce2fa: after.enforce_2fa,
              ssoRequired: after.sso_required,
              allowedSsoDomains: after.allowed_sso_domains,
              membersCanCreateTokens: after.members_can_create_tokens,
            },
          },
        });
      },
    );
    outboxRelayService.kick();
    if (!updated) {
      throw new NotFoundError("Workspace not found", "TENANT_NOT_FOUND");
    }
    // Every member's cached access carries the old policy: drop it so the new one applies now.
    const memberIds = await tenantRepository.listMemberIds(tenantId);
    await Promise.all(memberIds.map((userId) => this.invalidateMemberAccess(tenantId, userId)));
    return toWorkspaceResponse(updated);
  }

  async createInvitation(tenantId: string, invitedBy: string, input: CreateInvitationInput) {
    const { rawToken, tokenHash } = generateOpaqueToken();
    const invite = await tenantRepository.createInvitation(
      tenantId,
      {
        id: uuidv7(),
        email: input.email,
        role: input.role,
        tokenHash,
        invitedBy,
        expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
      },
      async (client, row) => {
        await auditService.recordInTransaction(client, {
          tenantId,
          actorId: invitedBy,
          action: "invitation.created",
          resourceType: "invitation",
          resourceId: row.id,
          payload: { emailSha256: emailFingerprint(row.email), role: row.role },
        });
        await enqueueInvitationEmail(client, tenantId, invitedBy, row.id, rawToken);
      },
    );
    if (invite === "ALREADY_MEMBER") {
      throw new ConflictError(
        "This person is already a member of the workspace",
        "INVITEE_ALREADY_MEMBER",
      );
    }
    if (invite === "ALREADY_PENDING") {
      throw new ConflictError(
        "This address already has a pending invitation",
        "INVITATION_ALREADY_PENDING",
      );
    }
    outboxRelayService.kick();

    logger.info(
      { tenantId, inviteId: invite.id, email: invite.email, role: invite.role },
      "Workspace invitation created",
    );

    return { invitation: toInvitationResponse(invite), inviteToken: rawToken };
  }

  async resendInvitation(tenantId: string, inviteId: string, actorId: string) {
    const { rawToken, tokenHash } = generateOpaqueToken();
    const invite = await tenantRepository.resendInvitation(
      tenantId,
      inviteId,
      { tokenHash, expiresAt: new Date(Date.now() + INVITATION_TTL_MS) },
      async (client, row) => {
        await auditService.recordInTransaction(client, {
          tenantId,
          actorId,
          action: "invitation.resent",
          resourceType: "invitation",
          resourceId: row.id,
          payload: { emailSha256: emailFingerprint(row.email), role: row.role },
        });
        await enqueueInvitationEmail(client, tenantId, actorId, row.id, rawToken);
      },
    );
    outboxRelayService.kick();
    if (!invite) {
      throw new NotFoundError(
        "This invitation was already accepted or withdrawn",
        "INVITATION_NOT_FOUND",
      );
    }
    return { invitation: toInvitationResponse(invite), inviteToken: rawToken };
  }

  async listPendingInvitations(tenantId: string) {
    const records = await tenantRepository.listPendingInvitations(tenantId);
    return records.map(toInvitationResponse);
  }

  async revokeInvitation(
    tenantId: string,
    inviteId: string,
    actorId: string | null,
  ): Promise<void> {
    const revoked = await tenantRepository.revokeInvitation(tenantId, inviteId, (client, row) =>
      auditService.recordInTransaction(client, {
        tenantId,
        actorId,
        action: "invitation.revoked",
        resourceType: "invitation",
        resourceId: inviteId,
        payload: { emailSha256: emailFingerprint(row.email), role: row.role },
      }),
    );
    outboxRelayService.kick();
    if (!revoked) {
      throw new NotFoundError("Pending invitation not found", "INVITATION_NOT_FOUND");
    }
  }

  async previewInvitation(rawToken: string) {
    const invite = await tenantRepository.resolveInvitationByHash(hashToken(rawToken));
    if (
      !invite ||
      invite.status !== "PENDING" ||
      new Date(invite.expires_at).getTime() <= Date.now()
    ) {
      throw new NotFoundError("Invitation is invalid, revoked, or expired", "INVALID_INVITATION");
    }
    return {
      tenantName: invite.tenant_name,
      role: invite.role,
      inviterName: invite.inviter_name,
      expiresAt: invite.expires_at,
    };
  }

  async acceptInvitation(rawToken: string, userId: string, userEmail: string) {
    const invite = await tenantRepository.resolveInvitationByHash(hashToken(rawToken));
    if (
      !invite ||
      invite.status !== "PENDING" ||
      new Date(invite.expires_at).getTime() <= Date.now()
    ) {
      throw new BadRequestError("Invitation is invalid, revoked, or expired", "INVALID_INVITATION");
    }

    if (invite.email.toLowerCase() !== userEmail.toLowerCase()) {
      throw new ForbiddenError(
        "This invitation was issued to a different email address",
        "INVITATION_EMAIL_MISMATCH",
      );
    }

    // The email binding above only means something if the account actually owns that
    // address. Signup issues a session before verification, so without this check
    // anyone holding a leaked/forwarded invite link could register the invitee's
    // (not yet registered) email and join with the invited role.
    const user = await userRepository.findById(userId);
    if (!user?.is_verified) {
      throw new ForbiddenError(
        "Verify your email address before accepting this invitation",
        "EMAIL_NOT_VERIFIED",
      );
    }

    const accepted = await tenantRepository.acceptInvitation(
      invite.id,
      invite.tenant_id,
      userId,
      invite.role,
      (client, { joined, role }) =>
        auditService.recordInTransaction(client, {
          tenantId: invite.tenant_id,
          actorId: userId,
          // An existing member keeps their role: don't log a join with a role never granted.
          action: joined ? "member.joined" : "invitation.accepted_existing_member",
          resourceType: "member",
          resourceId: userId,
          payload: joined
            ? { role, invitationId: invite.id }
            : { currentRole: role, invitedRole: invite.role, invitationId: invite.id },
        }),
    );
    outboxRelayService.kick();
    if (!accepted) {
      throw new ConflictError("Invitation has already been consumed", "INVITATION_ALREADY_USED");
    }

    await invalidateCache(tenantMembershipCacheKey(invite.tenant_id, userId));

    return {
      tenantId: invite.tenant_id,
      tenantName: invite.tenant_name,
      role: accepted.role,
    };
  }

  async listMembers(tenantId: string) {
    const records = await tenantRepository.listMembers(tenantId);
    return records.map(toMemberResponse);
  }

  async updateMemberRole(
    tenantId: string,
    targetUserId: string,
    role: TenantRole,
    actorId: string | null,
  ): Promise<void> {
    const outcome = await tenantRepository.updateMemberRole(
      tenantId,
      targetUserId,
      role,
      (client, { previousRole }) =>
        auditService.recordInTransaction(client, {
          tenantId,
          actorId,
          action: "member.role_changed",
          resourceType: "member",
          resourceId: targetUserId,
          payload: { from: previousRole, to: role },
        }),
    );
    outboxRelayService.kick();
    if (outcome === "NOT_FOUND") {
      throw new NotFoundError("Workspace member not found", "MEMBER_NOT_FOUND");
    }
    if (outcome === "LAST_OWNER") {
      throw new ConflictError(
        "Cannot demote the last OWNER of a workspace. Transfer ownership first.",
        "LAST_OWNER_REQUIRED",
      );
    }
    await this.invalidateMemberAccess(tenantId, targetUserId);
  }

  async removeMember(
    tenantId: string,
    targetUserId: string,
    actorId: string | null,
  ): Promise<void> {
    const result = await tenantRepository.removeMember(
      tenantId,
      targetUserId,
      (client, { previousRole, revokedPats }) =>
        auditService.recordInTransaction(client, {
          tenantId,
          actorId,
          action: actorId === targetUserId ? "member.left" : "member.removed",
          resourceType: "member",
          resourceId: targetUserId,
          payload: { previousRole, revokedPats },
        }),
    );
    outboxRelayService.kick();
    const outcome = result.outcome;
    if (outcome === "NOT_FOUND") {
      throw new NotFoundError("Workspace member not found", "MEMBER_NOT_FOUND");
    }
    if (outcome === "LAST_OWNER") {
      throw new ConflictError(
        "Cannot remove the last OWNER of a workspace. Transfer ownership first.",
        "LAST_OWNER_REQUIRED",
      );
    }
    await this.invalidateMemberAccess(
      tenantId,
      targetUserId,
      result.outcome === "OK" ? result.patTokenHashes : [],
    );
  }

  async transferOwnership(
    tenantId: string,
    currentOwnerId: string,
    newOwnerId: string,
  ): Promise<void> {
    if (currentOwnerId === newOwnerId) {
      throw new BadRequestError("Cannot transfer ownership to yourself", "INVALID_TRANSFER");
    }
    const outcome = await tenantRepository.transferOwnership(
      tenantId,
      currentOwnerId,
      newOwnerId,
      (client) =>
        auditService.recordInTransaction(client, {
          tenantId,
          actorId: currentOwnerId,
          action: "workspace.ownership_transferred",
          resourceType: "workspace",
          resourceId: tenantId,
          payload: { from: currentOwnerId, to: newOwnerId },
        }),
    );
    outboxRelayService.kick();
    if (outcome === "TARGET_NOT_MEMBER") {
      throw new NotFoundError("Target user is not a member of this workspace", "MEMBER_NOT_FOUND");
    }
    await Promise.all([
      this.invalidateMemberAccess(tenantId, currentOwnerId),
      this.invalidateMemberAccess(tenantId, newOwnerId),
    ]);
  }
}

export const tenantService = new TenantService();
