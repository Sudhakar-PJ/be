import { withTransaction } from "../../config/database";
import { securityEventService } from "../security-events/security-event.service";
import { logger } from "../../config/logger";
import { ConflictError, NotFoundError, UnauthorizedError } from "../../lib/apiError";
import { revokeAllAccessTokensForUser, revokeSessionAccessTokens } from "../../lib/revocation";
import {
  invalidateUserAccessCaches,
  purgeUserTenantDataAcrossTenants,
} from "../../services/user-access.service";
import { authTokenRepository } from "../auth/auth-token.repository";
import {
  generateOpaqueToken,
  hashPassword,
  hashToken,
  signAccessToken,
  verifyPassword,
} from "../../lib/crypto";
import { env } from "../../config/env";
import { uuidv7 } from "uuidv7";
import { type RequestMetadata } from "../auth/auth.service";
import { sessionRepository, type SessionRecord } from "../auth/session.repository";
import { userRepository, type UserAccountStatus, type UserRecord } from "./user.repository";
import {
  type ChangePasswordInput,
  type SessionSummaryResponse,
  type UpdateProfileInput,
  type UserProfileResponse,
} from "./user.schema";

export function toUserProfileResponse(
  user: UserRecord,
  status: UserAccountStatus,
): UserProfileResponse {
  return {
    id: user.id,
    email: user.email,
    fullName: user.full_name,
    isVerified: user.is_verified,
    timezone: user.timezone,
    locale: user.locale,
    avatarUrl: user.avatar_url,
    createdAt: user.created_at,
    // Whether a password exists, never the hash itself.
    hasPassword: user.password_hash !== null,
    mfaEnabled: status.mfaEnabled,
    backupCodesRemaining: status.backupCodesRemaining,
    pendingEmail: status.pendingEmail,
  };
}

/** The profile as the API returns it (GET/PATCH /users/me, refresh). */
export async function buildUserProfile(user: UserRecord): Promise<UserProfileResponse> {
  return toUserProfileResponse(user, await userRepository.getAccountStatus(user.id));
}

function toSessionSummary(
  session: SessionRecord,
  currentFamilyId: string | undefined,
): SessionSummaryResponse {
  return {
    id: session.id,
    userAgent: session.user_agent,
    ipAddress: session.ip_address,
    deviceName: session.device_name,
    lastActiveAt: session.last_active_at,
    createdAt: session.created_at,
    expiresAt: session.expires_at,
    current: currentFamilyId !== undefined && session.family_id === currentFamilyId,
  };
}

export class UserService {
  async getProfile(userId: string): Promise<UserProfileResponse> {
    const user = await userRepository.findById(userId);
    if (!user) {
      throw new NotFoundError("User not found", "USER_NOT_FOUND");
    }
    return buildUserProfile(user);
  }

  async updateProfile(userId: string, input: UpdateProfileInput): Promise<UserProfileResponse> {
    const updated = await userRepository.updateProfile(userId, {
      fullName: input.fullName,
      timezone: input.timezone,
      locale: input.locale,
      avatarUrl: input.avatarUrl,
    });
    if (!updated) {
      throw new NotFoundError("User not found", "USER_NOT_FOUND");
    }
    return buildUserProfile(updated);
  }

  /**
   * Changes the password, signs out every session and access token, and gives the
   * browser that made the change a fresh session (new family, new refresh token, new
   * access token) so the person who just proved the password isn't signed out too.
   */
  async changePassword(
    userId: string,
    input: ChangePasswordInput,
    current: { mfaVerified: boolean; meta: RequestMetadata },
  ): Promise<{ accessToken: string; rawRefreshToken: string }> {
    const user = await userRepository.findById(userId);
    if (!user || !user.password_hash) {
      throw new NotFoundError("User not found", "USER_NOT_FOUND");
    }

    const valid = await verifyPassword(user.password_hash, input.currentPassword);
    if (!valid) {
      throw new UnauthorizedError("Current password is incorrect", "INVALID_CREDENTIALS");
    }

    const newHash = await hashPassword(input.newPassword);

    const familyId = uuidv7();
    const { rawToken, tokenHash } = generateOpaqueToken();
    const authenticatedAt = new Date();

    await withTransaction(async (client) => {
      await userRepository.updatePasswordHash(userId, newHash, client);
      await sessionRepository.revokeAllForUser(userId, client);
      // This browser's replacement session. Re-entering the password is a fresh
      // authentication; the MFA state carries over from the session that asked.
      await sessionRepository.create(
        {
          id: uuidv7(),
          userId,
          tokenHash,
          familyId,
          expiresAt: new Date(
            authenticatedAt.getTime() + env.JWT_REFRESH_EXPIRES_IN_DAYS * 24 * 60 * 60 * 1000,
          ),
          userAgent: current.meta.userAgent ?? null,
          ipAddress: current.meta.ipAddress ?? null,
          authMethod: "password",
          mfaVerified: current.mfaVerified,
          authenticatedAt,
        },
        client,
      );
      // Outstanding reset links must not survive a password change.
      await authTokenRepository.invalidateActiveForUser(userId, "PASSWORD_RESET", client);
      await securityEventService.recordInTransaction(client, {
        userId,
        eventType: "auth.password_changed",
      });
    });

    // Every access token issued up to now dies, the caller's included. The marker
    // rejects tokens issued at or before its millisecond, so the replacement is minted
    // strictly after it.
    const revokedBeforeMs = Date.now();
    await revokeAllAccessTokensForUser(userId, revokedBeforeMs);
    while (Date.now() <= revokedBeforeMs) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    const accessToken = signAccessToken({
      sub: user.id,
      email: user.email,
      authMethod: "password",
      mfa: current.mfaVerified,
      authTime: authenticatedAt.getTime(),
      sid: familyId,
    });

    logger.info({ userId }, "Password changed; other sessions and JWTs revoked");
    return { accessToken, rawRefreshToken: rawToken };
  }

  async listSessions(userId: string, currentFamilyId?: string): Promise<SessionSummaryResponse[]> {
    const sessions = await sessionRepository.listActiveForUser(userId);
    return sessions.map((session) => toSessionSummary(session, currentFamilyId));
  }

  async revokeSession(userId: string, sessionId: string): Promise<void> {
    const revoked = await sessionRepository.revokeByIdForUser(sessionId, userId);
    if (!revoked) {
      throw new NotFoundError("Active session not found", "SESSION_NOT_FOUND");
    }
    // The device's access token dies now too, not when it expires.
    await revokeSessionAccessTokens([revoked.familyId]);
    await securityEventService.record({
      userId,
      eventType: "auth.session_revoked",
      metadata: { sessionId },
    });
  }

  async revokeOtherSessions(
    userId: string,
    current: { familyId?: string | undefined; refreshToken?: string | undefined },
  ): Promise<number> {
    const { count: revoked, familyIds } = await sessionRepository.revokeOtherForUser(userId, {
      ...(current.familyId ? { familyId: current.familyId } : {}),
      ...(current.refreshToken ? { tokenHash: hashToken(current.refreshToken) } : {}),
    });
    await revokeSessionAccessTokens(familyIds);
    await securityEventService.record({
      userId,
      eventType: "auth.other_sessions_revoked",
      metadata: { revoked },
    });
    return revoked;
  }

  /**
   * GDPR Right to Erasure: scrubs all PII on the user row in-place so immutable
   * hash-chained audit_logs remain intact, purges credentials/tokens/memberships,
   * and immediately revokes active JWTs via Redis denylist.
   */
  async anonymizeAccount(userId: string): Promise<void> {
    const cleanup = await withTransaction(async (client) => {
      // 1. Enforce last-OWNER invariant across all active workspaces
      const soleOwnerRes = await client.query<{ tenant_id: string }>(
        `SELECT tm.tenant_id
         FROM tenant_members tm
         INNER JOIN tenants t ON t.id = tm.tenant_id
         WHERE tm.user_id = $1
           AND tm.role = 'OWNER'
           AND t.deleted_at IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM tenant_members other
             WHERE other.tenant_id = tm.tenant_id
               AND other.role = 'OWNER'
               AND other.user_id <> $1
           )
         LIMIT 1;`,
        [userId],
      );

      if (soleOwnerRes.rows.length > 0) {
        throw new ConflictError(
          "You are the sole OWNER of an active workspace. Transfer ownership before anonymizing your account.",
          "SOLE_OWNER_CANNOT_ANONYMIZE",
        );
      }

      // 2. Capture the original email (needed to scrub copies of it elsewhere), then
      //    scrub PII on the users row in place (preserving FK references).
      const original = await client.query<{ email: string }>(
        `SELECT email FROM users WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
        [userId],
      );
      const originalEmail = original.rows[0]?.email;
      if (!originalEmail) {
        throw new NotFoundError("User not found or already anonymized", "USER_NOT_FOUND");
      }

      const anonymizedEmail = `deleted-${userId}@anonymized.local`;
      const updateRes = await client.query(
        `UPDATE users
         SET email = $2,
             full_name = '[Deleted User]',
             password_hash = NULL,
             avatar_url = NULL,
             is_verified = FALSE,
             deleted_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1 AND deleted_at IS NULL;`,
        [userId, anonymizedEmail],
      );

      if ((updateRes.rowCount ?? 0) === 0) {
        throw new NotFoundError("User not found or already anonymized", "USER_NOT_FOUND");
      }

      // 3. Tenant-scoped rows (PATs, project memberships) live under FORCE RLS, so they
      //    must be deleted per tenant with the tenant context set. Do this BEFORE
      //    tenant_members is deleted, because the tenant list is derived from it.
      const tenantCleanup = await purgeUserTenantDataAcrossTenants(client, userId);

      // 4. Scrub PII the user left in tenant-scoped tables (outbox payloads, activity
      //    metadata, invitations, webhook delivery logs) via gdpr_scrub_user_pii from
      //    migration 022. It is SECURITY INVOKER: it runs as app_runtime and reaches
      //    every tenant by setting the RLS tenant context per tenant itself.
      await client.query(`SELECT gdpr_scrub_user_pii($1, $2)`, [userId, originalEmail]);

      // 5. Purge global (non-RLS) credentials and memberships. Sequential on purpose:
      //    one pg client runs queries one at a time anyway, and a failure must abort
      //    the transaction before later statements are queued.
      await client.query(`DELETE FROM sessions WHERE user_id = $1;`, [userId]);
      await client.query(`DELETE FROM auth_tokens WHERE user_id = $1;`, [userId]);
      await client.query(`DELETE FROM user_identities WHERE user_id = $1;`, [userId]);
      await client.query(`DELETE FROM user_mfa_settings WHERE user_id = $1;`, [userId]);
      await client.query(`DELETE FROM user_backup_codes WHERE user_id = $1;`, [userId]);
      await client.query(`DELETE FROM tenant_members WHERE user_id = $1;`, [userId]);

      // Keep the account's security history, minus its personal data (IP / user agent),
      // and record the erasure itself without request metadata.
      await client.query(`SELECT scrub_security_events_pii($1)`, [userId]);
      await securityEventService.recordInTransaction(client, {
        userId,
        eventType: "account.anonymized",
        ipAddress: null,
        userAgent: null,
      });

      return tenantCleanup;
    });

    await revokeAllAccessTokensForUser(userId);
    await invalidateUserAccessCaches(userId, cleanup);
    logger.info(
      { userId, tenants: cleanup.tenantIds.length, patsDeleted: cleanup.patTokenHashes.length },
      "GDPR user anonymization completed",
    );
  }
}

export const userService = new UserService();
