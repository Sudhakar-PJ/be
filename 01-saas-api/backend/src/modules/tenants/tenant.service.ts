import { uuidv7 } from "uuidv7";
import { logger } from "../../config/logger";
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from "../../lib/apiError";
import { invalidateCache, patCacheKey, tenantMembershipCacheKey } from "../../lib/cache";
import { generateOpaqueToken, hashToken } from "../../lib/crypto";
import { type TenantRole } from "../../types/express";
import { tenantRepository } from "./tenant.repository";
import { userRepository } from "../users/user.repository";
import {
  type CreateInvitationInput,
  type CreateTenantInput,
  type UpdateTenantInput,
} from "./tenant.schema";

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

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
    const tenant = await tenantRepository.createWorkspace({
      id: uuidv7(),
      name: input.name,
      slug: input.slug,
      avatarUrl: input.avatarUrl,
      ownerUserId: userId,
    });
    logger.info({ tenantId: tenant.id, userId, slug: tenant.slug }, "Workspace created");
    return tenant;
  }

  async listWorkspaces(userId: string) {
    return tenantRepository.listForUser(userId);
  }

  async getWorkspace(tenantId: string) {
    const summary = await tenantRepository.getSummary(tenantId);
    if (!summary) {
      throw new NotFoundError("Workspace not found", "TENANT_NOT_FOUND");
    }
    return summary;
  }

  async updateWorkspace(tenantId: string, input: UpdateTenantInput) {
    const updated = await tenantRepository.updateTenant(tenantId, input);
    if (!updated) {
      throw new NotFoundError("Workspace not found", "TENANT_NOT_FOUND");
    }
    return updated;
  }

  async createInvitation(tenantId: string, invitedBy: string, input: CreateInvitationInput) {
    const { rawToken, tokenHash } = generateOpaqueToken();
    const invite = await tenantRepository.createInvitation(tenantId, {
      id: uuidv7(),
      email: input.email,
      role: input.role,
      tokenHash,
      invitedBy,
      expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
    });

    logger.info(
      { tenantId, inviteId: invite.id, email: invite.email, role: invite.role },
      "Workspace invitation created",
    );

    return {
      invitation: {
        id: invite.id,
        tenantId: invite.tenant_id,
        email: invite.email,
        role: invite.role,
        status: invite.status,
        expiresAt: invite.expires_at,
      },
      inviteToken: rawToken,
    };
  }

  async listPendingInvitations(tenantId: string) {
    return tenantRepository.listPendingInvitations(tenantId);
  }

  async revokeInvitation(tenantId: string, inviteId: string): Promise<void> {
    const revoked = await tenantRepository.revokeInvitation(tenantId, inviteId);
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
    );
    if (!accepted) {
      throw new ConflictError("Invitation has already been consumed", "INVITATION_ALREADY_USED");
    }

    await invalidateCache(tenantMembershipCacheKey(invite.tenant_id, userId));

    return {
      tenantId: invite.tenant_id,
      tenantName: invite.tenant_name,
      role: invite.role,
    };
  }

  async listMembers(tenantId: string) {
    return tenantRepository.listMembers(tenantId);
  }

  async updateMemberRole(tenantId: string, targetUserId: string, role: TenantRole): Promise<void> {
    const outcome = await tenantRepository.updateMemberRole(tenantId, targetUserId, role);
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

  async removeMember(tenantId: string, targetUserId: string): Promise<void> {
    const result = await tenantRepository.removeMember(tenantId, targetUserId);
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
    const outcome = await tenantRepository.transferOwnership(tenantId, currentOwnerId, newOwnerId);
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
