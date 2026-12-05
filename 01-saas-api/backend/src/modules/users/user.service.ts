import { withTransaction } from "../../config/database";
import { logger } from "../../config/logger";
import { redis } from "../../config/redis";
import { NotFoundError, UnauthorizedError } from "../../lib/apiError";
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
}

export const userService = new UserService();
