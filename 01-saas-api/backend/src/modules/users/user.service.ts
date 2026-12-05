import { withTransaction } from "../../config/database";
import { logger } from "../../config/logger";
import { redis } from "../../config/redis";
import { ConflictError, NotFoundError, UnauthorizedError } from "../../lib/apiError";
import { hashPassword, hashToken, verifyPassword } from "../../lib/crypto";
import { sessionRepository, type SessionRecord } from "../auth/session.repository";
import { userRepository, type UserRecord } from "./user.repository";
import {
  type ChangePasswordInput,
  type SessionSummaryResponse,
  type UpdateProfileInput,
  type UserProfileResponse,
} from "./user.schema";

function toUserProfileResponse(user: UserRecord): UserProfileResponse {
  return {
    id: user.id,
    email: user.email,
    fullName: user.full_name,
    isVerified: user.is_verified,
    timezone: user.timezone,
    locale: user.locale,
    avatarUrl: user.avatar_url,
    createdAt: user.created_at,
  };
}

function toSessionSummary(session: SessionRecord): SessionSummaryResponse {
  return {
    id: session.id,
    userAgent: session.user_agent,
    ipAddress: session.ip_address,
    deviceName: session.device_name,
    lastActiveAt: session.last_active_at,
    createdAt: session.created_at,
    expiresAt: session.expires_at,
  };
}

export class UserService {
  async getProfile(userId: string): Promise<UserProfileResponse> {
    const user = await userRepository.findById(userId);
    if (!user) {
      throw new NotFoundError("User not found", "USER_NOT_FOUND");
    }
    return toUserProfileResponse(user);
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
    return toUserProfileResponse(updated);
  }

  async changePassword(userId: string, input: ChangePasswordInput): Promise<void> {
    const user = await userRepository.findById(userId);
    if (!user || !user.password_hash) {
      throw new NotFoundError("User not found", "USER_NOT_FOUND");
    }

    const valid = await verifyPassword(user.password_hash, input.currentPassword);
    if (!valid) {
      throw new UnauthorizedError("Current password is incorrect", "INVALID_CREDENTIALS");
    }

    const newHash = await hashPassword(input.newPassword);

    await withTransaction(async (client) => {
      await userRepository.updatePasswordHash(userId, newHash, client);
      await sessionRepository.revokeAllForUser(userId, client);
    });

    await redis.setex(`denylist:user_before:${userId}`, 15 * 60, String(Date.now()));
    logger.info({ userId }, "Password changed; all sessions and JWTs revoked");
  }

  async listSessions(userId: string): Promise<SessionSummaryResponse[]> {
    const sessions = await sessionRepository.listActiveForUser(userId);
    return sessions.map(toSessionSummary);
  }

  async revokeSession(userId: string, sessionId: string): Promise<void> {
    const revoked = await sessionRepository.revokeByIdForUser(sessionId, userId);
    if (!revoked) {
      throw new NotFoundError("Active session not found", "SESSION_NOT_FOUND");
    }
  }

  async revokeOtherSessions(userId: string, currentRefreshToken?: string): Promise<number> {
    const currentHash = currentRefreshToken ? hashToken(currentRefreshToken) : undefined;
    return sessionRepository.revokeOtherForUser(userId, currentHash);
  }

  /**
   * GDPR Right to Erasure: scrubs all PII on the user row in-place so immutable
   * hash-chained audit_logs remain intact, purges credentials/tokens/memberships,
   * and immediately revokes active JWTs via Redis denylist.
   */
  async anonymizeAccount(userId: string): Promise<void> {
    await withTransaction(async (client) => {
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

      // 2. Scrub PII on users row in-place (preserving FK references in audit_logs/task_activities)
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

      // 3. Purge ephemeral credentials, MFA secrets, PATs, and workspace memberships
      await Promise.all([
        client.query(`DELETE FROM sessions WHERE user_id = $1;`, [userId]),
        client.query(`DELETE FROM auth_tokens WHERE user_id = $1;`, [userId]),
        client.query(`DELETE FROM user_identities WHERE user_id = $1;`, [userId]),
        client.query(`DELETE FROM user_mfa_settings WHERE user_id = $1;`, [userId]),
        client.query(`DELETE FROM user_backup_codes WHERE user_id = $1;`, [userId]),
        client.query(`DELETE FROM personal_access_tokens WHERE user_id = $1;`, [userId]),
        client.query(`DELETE FROM project_members WHERE user_id = $1;`, [userId]),
        client.query(`DELETE FROM tenant_members WHERE user_id = $1;`, [userId]),
      ]);
    });

    await redis.setex(`denylist:user_before:${userId}`, 15 * 60, String(Date.now()));
    logger.info({ userId }, "GDPR user anonymization completed");
  }
}

export const userService = new UserService();
