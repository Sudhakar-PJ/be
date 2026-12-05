import { uuidv7 } from "uuidv7";
import { env } from "../../config/env";
import { logger } from "../../config/logger";
import { BadRequestError, ConflictError, UnauthorizedError } from "../../lib/apiError";
import {
  generateOpaqueToken,
  hashPassword,
  hashToken,
  signAccessToken,
  signMfaToken,
  verifyAccessToken,
  verifyMfaToken,
  verifyPassword,
} from "../../lib/crypto";
import {
  type AuthResponse,
  type LoginInput,
  type SignupInput,
  type UserResponse,
} from "./auth.schemas";
import { sessionRepository } from "./session.repository";
import { userRepository, type UserRecord } from "../users/user.repository";
import { withTransaction } from "../../config/database";
import { outboxRepository } from "../outbox/outbox.repository";
import { outboxRelayService } from "../../services/outbox-relay.service";
import { getCorrelationId } from "../../lib/context";
import { redis } from "../../config/redis";
import {
  authArgon2DurationSeconds,
  authLoginAttemptsTotal,
  authTokenRefreshTotal,
} from "../../metrics/auth.metrics";
import { authTokenRepository, AuthTokenType } from "./auth-token.repository";
import { mfaService } from "./mfa.service";
import { mfaRepository } from "./mfa.repository";

const DUMMY_ARGON2_HASH =
  "$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHRzb21lc2FsdA$RdescudvJCsgqlqrcCHtcO3qK3FxIj5dSVWZwTQio6I";

export interface RequestMetadata {
  userAgent?: string | null;
  ipAddress?: string | null;
}

export interface AuthSessionResult extends AuthResponse {
  rawRefreshToken: string;
}

export interface TokenRefreshResult {
  accessToken: string;
  rawRefreshToken: string;
}

export type LoginResult =
  ({ mfaRequired: false } & AuthSessionResult) | { mfaRequired: true; mfaToken: string };

/**
 * Sanitizes a database UserRecord into a safe UserResponse (drops password_hash).
 */
function toUserResponse(user: UserRecord): UserResponse {
  return {
    id: user.id,
    email: user.email,
    fullName: user.full_name,
    isVerified: user.is_verified,
    createdAt: user.created_at,
  };
}

export class AuthService {
  /**
   * Registers a new user, hashes password with Argon2id, and initiates root session.
   */
  async signup(input: SignupInput, meta: RequestMetadata = {}): Promise<AuthSessionResult> {
    // 1. Verify email uniqueness
    const existing = await userRepository.findByEmail(input.email);
    if (existing) {
      throw new ConflictError("A user with this email already exists", "EMAIL_ALREADY_EXISTS");
    }

    // 2. Hash password with memory-hard Argon2id (outside DB transaction to avoid holding connections)
    const passwordHash = await hashPassword(input.password);

    const userId = uuidv7();
    const sessionId = uuidv7();
    const familyId = uuidv7();
    const { rawToken, tokenHash } = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + env.JWT_REFRESH_EXPIRES_IN_DAYS * 24 * 60 * 60 * 1000);
    const correlationId = getCorrelationId() ?? userId;
    const enqueuedAt = new Date().toISOString();

    // 3. Atomically create user + root session + welcome email outbox event
    const user = await withTransaction(async (client) => {
      const createdUser = await userRepository.create(
        {
          id: userId,
          email: input.email,
          password_hash: passwordHash,
          full_name: input.fullName,
        },
        client,
      );

      await sessionRepository.create(
        {
          id: sessionId,
          userId: createdUser.id,
          tokenHash,
          familyId,
          expiresAt,
          userAgent: meta.userAgent ?? null,
          ipAddress: meta.ipAddress ?? null,
        },
        client,
      );

      await outboxRepository.insert(
        {
          tenantId: null,
          eventType: "job.welcome_email",
          payload: {
            correlationId,
            actorId: createdUser.id,
            enqueuedAt,
            userId: createdUser.id,
            email: createdUser.email,
            name: createdUser.full_name,
          },
        },
        client,
      );

      return createdUser;
    });

    outboxRelayService.kick();

    // 4. Mint stateless RS256 Access Token
    const accessToken = signAccessToken({
      sub: user.id,
      email: user.email,
    });

    return {
      user: toUserResponse(user),
      accessToken,
      rawRefreshToken: rawToken,
    };
  }

  private async issueSessionAndTokens(
    user: UserRecord,
    meta: RequestMetadata = {},
  ): Promise<AuthSessionResult> {
    const sessionId = uuidv7();
    const familyId = uuidv7();
    const { rawToken, tokenHash } = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + env.JWT_REFRESH_EXPIRES_IN_DAYS * 24 * 60 * 60 * 1000);

    await sessionRepository.create({
      id: sessionId,
      userId: user.id,
      tokenHash,
      familyId,
      expiresAt,
      userAgent: meta.userAgent ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    const accessToken = signAccessToken({
      sub: user.id,
      email: user.email,
    });

    return {
      user: toUserResponse(user),
      accessToken,
      rawRefreshToken: rawToken,
    };
  }

  /**
   * Authenticates user credentials and either returns an MFA challenge or creates a session.
   */
  async login(input: LoginInput, meta: RequestMetadata = {}): Promise<LoginResult> {
    const user = await userRepository.findByEmail(input.email);
    if (!user || !user.password_hash) {
      const argonStart = process.hrtime.bigint();
      await verifyPassword(DUMMY_ARGON2_HASH, input.password).catch(() => false);
      const argonDurationSeconds = Number(process.hrtime.bigint() - argonStart) / 1e9;
      authArgon2DurationSeconds.observe(argonDurationSeconds);

      authLoginAttemptsTotal.inc({ status: "failure" });
      throw new UnauthorizedError("Invalid email or password", "INVALID_CREDENTIALS");
    }

    const argonStart = process.hrtime.bigint();
    const isValid = await verifyPassword(user.password_hash, input.password);
    const argonDurationSeconds = Number(process.hrtime.bigint() - argonStart) / 1e9;
    authArgon2DurationSeconds.observe(argonDurationSeconds);

    if (!isValid) {
      authLoginAttemptsTotal.inc({ status: "failure" });
      throw new UnauthorizedError("Invalid email or password", "INVALID_CREDENTIALS");
    }

    authLoginAttemptsTotal.inc({ status: "success" });

    if (await mfaRepository.isTotpEnabled(user.id)) {
      return {
        mfaRequired: true,
        mfaToken: signMfaToken({ sub: user.id, email: user.email }),
      };
    }

    const sessionResult = await this.issueSessionAndTokens(user, meta);
    return {
      mfaRequired: false,
      ...sessionResult,
    };
  }

  async verifyMfaLogin(
    mfaToken: string,
    challenge: { totpCode?: string | undefined; backupCode?: string | undefined },
    meta: RequestMetadata = {},
  ): Promise<AuthSessionResult> {
    const payload = verifyMfaToken(mfaToken);
    await mfaService.verifyChallenge(payload.sub, challenge);

    const user = await userRepository.findById(payload.sub);
    if (!user) {
      throw new UnauthorizedError("User not found", "UNAUTHORIZED");
    }

    return this.issueSessionAndTokens(user, meta);
  }

  /**
   * Rotates a refresh token and issues a new access token.
   * Detects reuse/replay attacks and executes family-wide revocation.
   */
  async refresh(rawRefreshToken: string, meta: RequestMetadata = {}): Promise<TokenRefreshResult> {
    // 1. Compute SHA-256 hash of the presented token
    const tokenHash = hashToken(rawRefreshToken);

    // 2. Look up session in database
    const session = await sessionRepository.findByTokenHash(tokenHash);
    if (!session) {
      throw new UnauthorizedError("Invalid or expired refresh token", "INVALID_REFRESH_TOKEN");
    }

    // 3. 🚨 THEFT DETECTION: If token was already revoked, someone is replaying an old token!
    if (session.is_revoked) {
      authTokenRefreshTotal.inc({ status: "replay_detected" });

      logger.warn(
        { userId: session.user_id, familyId: session.family_id },
        "🚨 Refresh token reuse detected! Revoking entire session family.",
      );

      // Execute the Nuclear Option: revoke all sessions in this family
      await sessionRepository.revokeFamily(session.family_id, session.user_id);

      throw new UnauthorizedError(
        "Refresh token reuse detected. All sessions in this family have been revoked.",
        "TOKEN_REUSE_DETECTED",
      );
    }

    // 4. Check expiration
    if (new Date() > new Date(session.expires_at)) {
      authTokenRefreshTotal.inc({ status: "expired" });
      throw new UnauthorizedError("Refresh token has expired", "TOKEN_EXPIRED");
    }

    // 5. Verify the user still exists
    const user = await userRepository.findById(session.user_id);
    if (!user) {
      throw new UnauthorizedError("User not found", "USER_NOT_FOUND");
    }

    // 6. Rotate session atomically within a PostgreSQL transaction
    const newSessionId = uuidv7();
    const { rawToken: newRawToken, tokenHash: newTokenHash } = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + env.JWT_REFRESH_EXPIRES_IN_DAYS * 24 * 60 * 60 * 1000);

    const rotatedSession = await sessionRepository.rotate(session.id, {
      id: newSessionId,
      userId: user.id,
      tokenHash: newTokenHash,
      familyId: session.family_id,
      expiresAt,
      userAgent: meta.userAgent ?? null,
      ipAddress: meta.ipAddress ?? null,
    });

    if (!rotatedSession) {
      authTokenRefreshTotal.inc({ status: "replay_detected" });

      logger.warn(
        { userId: session.user_id, familyId: session.family_id },
        "🚨 Concurrent refresh token rotation detected! Revoking entire session family.",
      );

      await sessionRepository.revokeFamily(session.family_id, session.user_id);

      throw new UnauthorizedError(
        "Refresh token reuse detected. All sessions in this family have been revoked.",
        "TOKEN_REUSE_DETECTED",
      );
    }

    // 7. Mint fresh Access Token
    const accessToken = signAccessToken({
      sub: user.id,
      email: user.email,
    });

    authTokenRefreshTotal.inc({ status: "success" });
    return {
      accessToken,
      rawRefreshToken: newRawToken,
    };
  }

  /**
   * Logs out a session by revoking its refresh token hash.
   */
  async logout(rawRefreshToken: string): Promise<void> {
    const tokenHash = hashToken(rawRefreshToken);
    await sessionRepository.revokeByTokenHash(tokenHash);
  }

  /**
   * Immediately invalidates an active JWT access token by adding its jti to Redis
   * with a TTL equal to the token's remaining lifespan.
   */
  async denylistAccessToken(rawAccessToken: string): Promise<void> {
    try {
      const decoded = verifyAccessToken(rawAccessToken);
      if (!decoded.jti || !decoded.exp) return;

      const nowInSeconds = Math.floor(Date.now() / 1000);
      const ttlSeconds = decoded.exp - nowInSeconds;

      if (ttlSeconds > 0) {
        await redis.setex(`denylist:jwt:${decoded.jti}`, ttlSeconds, "1");
        logger.info({ jti: decoded.jti, ttlSeconds }, "Access token added to revocation denylist");
      }
    } catch {
      // If token is already invalid or expired, no denylist entry is needed
    }
  }

  private async issueAuthTokenAndEnqueue(
    user: UserRecord,
    tokenType: AuthTokenType,
    ttlMs: number,
    outboxEventType: "job.email_verification" | "job.password_reset",
  ): Promise<void> {
    const { rawToken, tokenHash } = generateOpaqueToken();
    const tokenId = uuidv7();
    const expiresAt = new Date(Date.now() + ttlMs);
    const correlationId = getCorrelationId() ?? user.id;

    await withTransaction(async (client) => {
      await authTokenRepository.invalidateActiveForUser(user.id, tokenType, client);
      await authTokenRepository.create(
        {
          id: tokenId,
          userId: user.id,
          tokenHash,
          type: tokenType,
          expiresAt,
        },
        client,
      );

      await outboxRepository.insert(
        {
          eventType: outboxEventType,
          payload: {
            correlationId,
            actorId: user.id,
            enqueuedAt: new Date().toISOString(),
            userId: user.id,
            email: user.email,
            name: user.full_name,
            token: rawToken,
          },
        },
        client,
      );
    });

    outboxRelayService.kick();
  }

  /**
   * Generates a 24h email verification token and enqueues an email via the outbox.
   * Silently no-ops for unknown or already-verified emails to prevent user enumeration.
   */
  async resendVerification(email: string): Promise<void> {
    const user = await userRepository.findByEmail(email);
    if (!user || user.is_verified) {
      return;
    }
    await this.issueAuthTokenAndEnqueue(
      user,
      "EMAIL_VERIFICATION",
      24 * 60 * 60 * 1000,
      "job.email_verification",
    );
  }

  /**
   * Atomically consumes a single-use verification token and marks the user verified.
   */
  async verifyEmail(rawToken: string): Promise<void> {
    const tokenHash = hashToken(rawToken);

    await withTransaction(async (client) => {
      const consumed = await authTokenRepository.consumeToken(
        tokenHash,
        "EMAIL_VERIFICATION",
        client,
      );
      if (!consumed) {
        throw new BadRequestError(
          "Verification token is invalid or has expired",
          "INVALID_VERIFICATION_TOKEN",
        );
      }

      await userRepository.markVerified(consumed.user_id, client);
    });
  }

  /**
   * Generates a 1-hour password reset token and enqueues an email via the outbox.
   * Always succeeds silently to prevent user enumeration.
   */
  async forgotPassword(email: string): Promise<void> {
    const user = await userRepository.findByEmail(email);
    if (!user) {
      return;
    }
    await this.issueAuthTokenAndEnqueue(
      user,
      "PASSWORD_RESET",
      60 * 60 * 1000,
      "job.password_reset",
    );
  }

  /**
   * Consumes a 1-hour reset token, updates password hash, revokes ALL active sessions,
   * and sets `denylist:user_before:<userId>` in Redis to invalidate all active JWTs.
   */
  async resetPassword(rawToken: string, newPassword: string): Promise<void> {
    const tokenHash = hashToken(rawToken);
    // Hash with Argon2id outside DB transaction to avoid holding connections
    const newPasswordHash = await hashPassword(newPassword);

    const userId = await withTransaction(async (client) => {
      const consumed = await authTokenRepository.consumeToken(tokenHash, "PASSWORD_RESET", client);
      if (!consumed) {
        throw new BadRequestError(
          "Password reset token is invalid or has expired",
          "INVALID_RESET_TOKEN",
        );
      }

      await userRepository.updatePasswordHash(consumed.user_id, newPasswordHash, client);
      await sessionRepository.revokeAllForUser(consumed.user_id, client);
      return consumed.user_id;
    });

    // Invalidate all existing access JWTs issued before this timestamp (15m TTL)
    await redis.setex(`denylist:user_before:${userId}`, 15 * 60, String(Date.now()));
    logger.info({ userId }, "Password reset completed; all sessions and JWTs revoked");
  }
}

export const authService = new AuthService();
