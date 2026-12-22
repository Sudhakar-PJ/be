import { uuidv7 } from "uuidv7";
import type { PoolClient } from "pg";
import { EMAIL_VERIFICATION_TOKEN_TTL_MS, PASSWORD_RESET_TOKEN_TTL_MS } from "./token-lifetimes";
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
import { authTokenAad, encryptSecret } from "../../lib/envelope-encryption";
import { revokeAllAccessTokensForUser, revokeSessionAccessTokens } from "../../lib/revocation";
import {
  type AuthResponse,
  type LoginInput,
  type SignupInput,
  type UserResponse,
} from "./auth.schemas";
import { sessionRepository, type SessionAuthMethod } from "./session.repository";
import { userRepository, type UserRecord } from "../users/user.repository";
import { withTransaction } from "../../config/database";
import { emailFingerprint, securityEventService } from "../security-events/security-event.service";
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
import { buildUserProfile } from "../users/user.service";
import { type UserProfileResponse } from "../users/user.schema";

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
  /** The same profile as GET /users/me: a page load needs no second request for it. */
  user: UserProfileResponse;
}

export interface SessionAuthContext {
  authMethod: SessionAuthMethod;
  mfaVerified: boolean;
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

/** At most one unknown-email failed sign-in is recorded per email per this window. */
const UNKNOWN_EMAIL_FAILURE_WINDOW_SECONDS = 15 * 60;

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

    // 3. Atomically create user + root session + welcome and verification email outbox events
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

      // The welcome email tells the user to verify via a separate email: send it here,
      // in the same transaction, so the user never exists without a pending verification.
      await this.insertAuthTokenAndOutbox(
        client,
        createdUser,
        "EMAIL_VERIFICATION",
        EMAIL_VERIFICATION_TOKEN_TTL_MS,
        "job.email_verification",
      );

      await securityEventService.recordInTransaction(client, {
        userId: createdUser.id,
        eventType: "auth.signup",
        metadata: { authMethod: "password" },
      });

      return createdUser;
    });

    outboxRelayService.kick();

    // 4. Mint stateless RS256 Access Token (session row defaults: password, no MFA, now)
    const accessToken = signAccessToken({
      sub: user.id,
      email: user.email,
      authMethod: "password",
      mfa: false,
      authTime: Date.now(),
      sid: familyId,
    });

    return {
      user: toUserResponse(user),
      accessToken,
      rawRefreshToken: rawToken,
    };
  }

  /**
   * Creates a new session family and mints its first access token. The auth context
   * (method, MFA, auth time) is persisted on the session so refresh can re-mint the
   * same claims instead of silently downgrading them.
   */
  async issueSessionAndTokens(
    user: UserRecord,
    meta: RequestMetadata = {},
    context: SessionAuthContext = { authMethod: "password", mfaVerified: false },
  ): Promise<AuthSessionResult> {
    const sessionId = uuidv7();
    const familyId = uuidv7();
    const { rawToken, tokenHash } = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + env.JWT_REFRESH_EXPIRES_IN_DAYS * 24 * 60 * 60 * 1000);
    const authenticatedAt = new Date();

    await sessionRepository.create({
      id: sessionId,
      userId: user.id,
      tokenHash,
      familyId,
      expiresAt,
      userAgent: meta.userAgent ?? null,
      ipAddress: meta.ipAddress ?? null,
      authMethod: context.authMethod,
      mfaVerified: context.mfaVerified,
      authenticatedAt,
    });

    await securityEventService.record({
      userId: user.id,
      eventType: "auth.login_succeeded",
      metadata: { authMethod: context.authMethod, mfaVerified: context.mfaVerified, sessionId },
    });

    const accessToken = signAccessToken({
      sub: user.id,
      email: user.email,
      authMethod: context.authMethod,
      mfa: context.mfaVerified,
      authTime: authenticatedAt.getTime(),
      sid: familyId,
    });

    return {
      user: toUserResponse(user),
      accessToken,
      rawRefreshToken: rawToken,
    };
  }

  /**
   * Failed sign-ins on unknown emails are attacker-controlled, so record at most one per
   * email fingerprint per window (the metric above still counts every attempt). If Redis
   * is unavailable, record anyway: losing the throttle beats losing the event.
   */
  private async shouldRecordUnknownEmailFailure(email: string): Promise<boolean> {
    try {
      const first = await redis.set(
        `secev:unknown-email:${emailFingerprint(email)}`,
        "1",
        "EX",
        UNKNOWN_EMAIL_FAILURE_WINDOW_SECONDS,
        "NX",
      );
      return first === "OK";
    } catch {
      return true;
    }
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
      if (user) {
        await securityEventService.record({
          userId: user.id,
          eventType: "auth.login_failed",
          metadata: { reason: "no_password_set" },
        });
      } else if (await this.shouldRecordUnknownEmailFailure(input.email)) {
        await securityEventService.record({
          userId: null,
          eventType: "auth.login_failed",
          metadata: { reason: "unknown_email", emailSha256: emailFingerprint(input.email) },
        });
      }
      throw new UnauthorizedError("Invalid email or password", "INVALID_CREDENTIALS");
    }

    const argonStart = process.hrtime.bigint();
    const isValid = await verifyPassword(user.password_hash, input.password);
    const argonDurationSeconds = Number(process.hrtime.bigint() - argonStart) / 1e9;
    authArgon2DurationSeconds.observe(argonDurationSeconds);

    if (!isValid) {
      authLoginAttemptsTotal.inc({ status: "failure" });
      await securityEventService.record({
        userId: user.id,
        eventType: "auth.login_failed",
        metadata: { reason: "invalid_password" },
      });
      throw new UnauthorizedError("Invalid email or password", "INVALID_CREDENTIALS");
    }

    authLoginAttemptsTotal.inc({ status: "success" });

    if (await mfaRepository.isTotpEnabled(user.id)) {
      return {
        mfaRequired: true,
        mfaToken: signMfaToken({ sub: user.id, email: user.email, authMethod: "password" }),
      };
    }

    const sessionResult = await this.issueSessionAndTokens(user, meta, {
      authMethod: "password",
      mfaVerified: false,
    });
    return {
      mfaRequired: false,
      ...sessionResult,
    };
  }

  /**
   * Second factor. The MFA token is single-use and attempt-limited (per token and per
   * user) inside mfaService, so a stolen password alone cannot brute-force TOTP codes.
   */
  async verifyMfaLogin(
    mfaToken: string,
    challenge: { totpCode?: string | undefined; backupCode?: string | undefined },
    meta: RequestMetadata = {},
  ): Promise<AuthSessionResult> {
    const payload = verifyMfaToken(mfaToken);
    try {
      await mfaService.verifyLoginChallenge(payload, challenge);
    } catch (err) {
      await securityEventService.record({
        userId: payload.sub,
        eventType: "auth.mfa_failed",
        metadata: {
          method: challenge.backupCode ? "backup_code" : "totp",
          code: (err as { code?: string }).code ?? "UNKNOWN",
        },
      });
      throw err;
    }

    const user = await userRepository.findById(payload.sub);
    if (!user) {
      throw new UnauthorizedError("User not found", "UNAUTHORIZED");
    }

    return this.issueSessionAndTokens(user, meta, {
      authMethod: payload.authMethod ?? "password",
      mfaVerified: true,
    });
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
      await revokeSessionAccessTokens([session.family_id]);
      await securityEventService.record({
        userId: session.user_id,
        eventType: "auth.refresh_token_reuse_detected",
        metadata: { familyId: session.family_id, kind: "replayed_revoked_token" },
      });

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

    // 6. Rotate session atomically within a PostgreSQL transaction.
    //    The child inherits the parent's expiry (absolute session lifetime: refreshing
    //    must not extend a stolen session forever) and its auth context (method, MFA,
    //    auth time) so the new access token carries the same claims as the original.
    const newSessionId = uuidv7();
    const { rawToken: newRawToken, tokenHash: newTokenHash } = generateOpaqueToken();

    const rotatedSession = await sessionRepository.rotate(session.id, {
      id: newSessionId,
      userId: user.id,
      tokenHash: newTokenHash,
      familyId: session.family_id,
      expiresAt: new Date(session.expires_at),
      userAgent: meta.userAgent ?? null,
      ipAddress: meta.ipAddress ?? null,
      authMethod: session.auth_method,
      mfaVerified: session.mfa_verified,
      authenticatedAt: new Date(session.authenticated_at),
    });

    if (!rotatedSession) {
      authTokenRefreshTotal.inc({ status: "replay_detected" });

      logger.warn(
        { userId: session.user_id, familyId: session.family_id },
        "🚨 Concurrent refresh token rotation detected! Revoking entire session family.",
      );

      await sessionRepository.revokeFamily(session.family_id, session.user_id);
      await revokeSessionAccessTokens([session.family_id]);
      await securityEventService.record({
        userId: session.user_id,
        eventType: "auth.refresh_token_reuse_detected",
        metadata: { familyId: session.family_id, kind: "concurrent_rotation" },
      });

      throw new UnauthorizedError(
        "Refresh token reuse detected. All sessions in this family have been revoked.",
        "TOKEN_REUSE_DETECTED",
      );
    }

    // 7. Mint fresh Access Token with the session's original auth context
    const accessToken = signAccessToken({
      sub: user.id,
      email: user.email,
      authMethod: session.auth_method,
      mfa: session.mfa_verified,
      authTime: new Date(session.authenticated_at).getTime(),
      sid: session.family_id,
    });

    authTokenRefreshTotal.inc({ status: "success" });
    return {
      accessToken,
      rawRefreshToken: newRawToken,
      user: await buildUserProfile(user),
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

  /**
   * Inside the caller's transaction: invalidates the user's active tokens of this type,
   * stores a fresh single-use token (hash only) and queues the email carrying it
   * (raw token encrypted in the outbox payload).
   */
  private async insertAuthTokenAndOutbox(
    client: PoolClient,
    user: UserRecord,
    tokenType: AuthTokenType,
    ttlMs: number,
    outboxEventType: "job.email_verification" | "job.password_reset",
  ): Promise<void> {
    const { rawToken, tokenHash } = generateOpaqueToken();
    const correlationId = getCorrelationId() ?? user.id;

    await authTokenRepository.invalidateActiveForUser(user.id, tokenType, client);
    await authTokenRepository.create(
      {
        id: uuidv7(),
        userId: user.id,
        tokenHash,
        type: tokenType,
        expiresAt: new Date(Date.now() + ttlMs),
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
          tokenEnvelope: encryptSecret(rawToken, authTokenAad(user.id)),
        },
      },
      client,
    );
  }

  private async issueAuthTokenAndEnqueue(
    user: UserRecord,
    tokenType: AuthTokenType,
    ttlMs: number,
    outboxEventType: "job.email_verification" | "job.password_reset",
  ): Promise<void> {
    await withTransaction(async (client) => {
      await this.insertAuthTokenAndOutbox(client, user, tokenType, ttlMs, outboxEventType);

      if (tokenType === "PASSWORD_RESET") {
        await securityEventService.recordInTransaction(client, {
          userId: user.id,
          eventType: "auth.password_reset_requested",
        });
      }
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
      EMAIL_VERIFICATION_TOKEN_TTL_MS,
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
      await securityEventService.recordInTransaction(client, {
        userId: consumed.user_id,
        eventType: "auth.email_verified",
      });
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
      PASSWORD_RESET_TOKEN_TTL_MS,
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
      await securityEventService.recordInTransaction(client, {
        userId: consumed.user_id,
        eventType: "auth.password_reset_completed",
      });
      return consumed.user_id;
    });

    // Invalidate all existing access JWTs issued before this timestamp
    await revokeAllAccessTokensForUser(userId);
    logger.info({ userId }, "Password reset completed; all sessions and JWTs revoked");
  }
}

export const authService = new AuthService();
