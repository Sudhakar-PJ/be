import { redis } from "../../config/redis";
import { securityEventService } from "../security-events/security-event.service";
import {
  BadRequestError,
  ServiceUnavailableError,
  TooManyRequestsError,
  UnauthorizedError,
} from "../../lib/apiError";
import { hashToken, verifyPassword, type MfaChallengePayload } from "../../lib/crypto";
import { decryptSecret, encryptSecret } from "../../lib/envelope-encryption";
import {
  buildOtpAuthUri,
  generateBackupCodes,
  generateTotpSecret,
  verifyTotpCode,
} from "../../lib/totp";
import { userRepository } from "../users/user.repository";
import { mfaRepository } from "./mfa.repository";

const MFA_MAX_FAILURES_PER_TOKEN = 5;
const MFA_MAX_FAILURES_PER_USER = 10;
const MFA_USER_FAILURE_WINDOW_SECONDS = 15 * 60;

function mfaAad(userId: string): string {
  return `mfa:${userId}`;
}

export class MfaService {
  private async assertTotpCodeValidAndUnused(
    userId: string,
    encryptedSecret: string,
    code: string,
  ): Promise<void> {
    const secret = decryptSecret(encryptedSecret, mfaAad(userId));
    const { valid, matchedStep } = verifyTotpCode(secret, code);
    if (!valid || matchedStep === null) {
      throw new UnauthorizedError("Invalid TOTP verification code", "INVALID_MFA_CODE");
    }

    // Prevent same-30s-window TOTP replay via atomic Redis SET NX EX
    const replayKey = `mfa:totp_used:${userId}:${matchedStep}`;
    const acquired = await redis.set(replayKey, "1", "EX", 90, "NX");
    if (!acquired) {
      throw new UnauthorizedError("TOTP code has already been used", "MFA_CODE_REPLAYED");
    }
  }

  async setupTotp(userId: string, email: string): Promise<{ secret: string; otpauthUri: string }> {
    const existing = await mfaRepository.getSettings(userId);
    if (existing?.totp_enabled) {
      throw new BadRequestError("TOTP MFA is already enabled", "MFA_ALREADY_ENABLED");
    }

    const secret = generateTotpSecret();
    const encrypted = encryptSecret(secret, mfaAad(userId));
    await mfaRepository.upsertSetupSecret(userId, encrypted);

    return {
      secret,
      otpauthUri: buildOtpAuthUri(email, secret),
    };
  }

  async enableTotp(userId: string, code: string): Promise<void> {
    const settings = await mfaRepository.getSettings(userId);
    if (!settings?.totp_secret_encrypted) {
      throw new BadRequestError("TOTP setup has not been initiated", "MFA_NOT_SETUP");
    }
    if (settings.totp_enabled) {
      throw new BadRequestError("TOTP MFA is already enabled", "MFA_ALREADY_ENABLED");
    }

    await this.assertTotpCodeValidAndUnused(userId, settings.totp_secret_encrypted, code);
    await mfaRepository.enableTotp(userId);
    await securityEventService.record({ userId, eventType: "auth.mfa_enabled" });
  }

  async disableTotp(userId: string, password: string, code: string): Promise<void> {
    const user = await userRepository.findById(userId);
    if (!user || !user.password_hash) {
      throw new UnauthorizedError("Invalid password or SSO-only account", "INVALID_CREDENTIALS");
    }

    const passwordValid = await verifyPassword(user.password_hash, password);
    if (!passwordValid) {
      throw new UnauthorizedError("Invalid password", "INVALID_CREDENTIALS");
    }

    const settings = await mfaRepository.getSettings(userId);
    if (!settings?.totp_enabled || !settings.totp_secret_encrypted) {
      throw new BadRequestError("TOTP MFA is not enabled", "MFA_NOT_ENABLED");
    }

    await this.assertTotpCodeValidAndUnused(userId, settings.totp_secret_encrypted, code);
    await mfaRepository.disableTotp(userId);
    await securityEventService.record({ userId, eventType: "auth.mfa_disabled" });
  }

  async generateBackupCodes(userId: string): Promise<string[]> {
    const settings = await mfaRepository.getSettings(userId);
    if (!settings?.totp_enabled) {
      throw new BadRequestError(
        "Enable TOTP MFA before generating backup codes",
        "MFA_NOT_ENABLED",
      );
    }

    const plainCodes = generateBackupCodes(10);
    const hashes = plainCodes.map((c) => hashToken(c.toLowerCase()));
    await mfaRepository.replaceBackupCodes(userId, hashes);
    await securityEventService.record({
      userId,
      eventType: "auth.backup_codes_regenerated",
      metadata: { count: plainCodes.length },
    });
    return plainCodes;
  }

  /**
   * Login-time MFA check with brute-force protection:
   *  - each MFA challenge token allows at most MFA_MAX_FAILURES_PER_TOKEN wrong codes,
   *  - each user allows at most MFA_MAX_FAILURES_PER_USER wrong codes per window
   *    (re-running the password step to get a fresh token does not reset this),
   *  - a challenge token is single-use: once it has produced a session it is spent.
   * Fails closed if Redis is unavailable (no counters means no protection).
   */
  async verifyLoginChallenge(
    challenge: MfaChallengePayload,
    input: { totpCode?: string | undefined; backupCode?: string | undefined },
  ): Promise<void> {
    const userId = challenge.sub;
    const tokenFailKey = `mfa:fail:token:${challenge.jti}`;
    const userFailKey = `mfa:fail:user:${userId}`;
    const tokenUsedKey = `mfa:used:token:${challenge.jti}`;
    const tokenTtlSeconds = Math.max(1, challenge.exp - Math.floor(Date.now() / 1000));

    let tokenFails: number;
    let userFails: number;
    let alreadyUsed: boolean;
    try {
      const [tf, uf, used] = await redis.mget(tokenFailKey, userFailKey, tokenUsedKey);
      tokenFails = Number(tf ?? 0);
      userFails = Number(uf ?? 0);
      alreadyUsed = used !== null;
    } catch {
      throw new ServiceUnavailableError(
        "MFA verification is temporarily unavailable",
        "MFA_UNAVAILABLE",
      );
    }

    if (alreadyUsed) {
      throw new UnauthorizedError("MFA challenge token has already been used", "MFA_TOKEN_USED");
    }
    if (userFails >= MFA_MAX_FAILURES_PER_USER) {
      throw new TooManyRequestsError(
        "Too many failed MFA attempts. Try again later.",
        "MFA_LOCKED",
      );
    }
    if (tokenFails >= MFA_MAX_FAILURES_PER_TOKEN) {
      throw new UnauthorizedError(
        "Too many failed attempts for this MFA challenge. Log in again.",
        "MFA_TOKEN_LOCKED",
      );
    }

    try {
      await this.verifyChallenge(userId, input);
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        await redis
          .multi()
          .incr(tokenFailKey)
          .expire(tokenFailKey, tokenTtlSeconds)
          .incr(userFailKey)
          .expire(userFailKey, MFA_USER_FAILURE_WINDOW_SECONDS)
          .exec()
          .catch(() => undefined);
      }
      throw err;
    }

    // Spend the token atomically; a concurrent second use of the same token loses.
    const spent = await redis.set(tokenUsedKey, "1", "EX", tokenTtlSeconds, "NX");
    if (!spent) {
      throw new UnauthorizedError("MFA challenge token has already been used", "MFA_TOKEN_USED");
    }
    await redis.del(userFailKey).catch(() => undefined);
  }

  async verifyChallenge(
    userId: string,
    input: { totpCode?: string | undefined; backupCode?: string | undefined },
  ): Promise<void> {
    const settings = await mfaRepository.getSettings(userId);
    if (!settings?.totp_enabled || !settings.totp_secret_encrypted) {
      throw new UnauthorizedError("MFA is not enabled for this account", "MFA_NOT_ENABLED");
    }

    if (input.totpCode) {
      await this.assertTotpCodeValidAndUnused(
        userId,
        settings.totp_secret_encrypted,
        input.totpCode,
      );
      return;
    }

    if (input.backupCode) {
      const codeHash = hashToken(input.backupCode.trim().toLowerCase());
      const consumed = await mfaRepository.consumeBackupCode(userId, codeHash);
      if (!consumed) {
        throw new UnauthorizedError("Invalid or already used backup code", "INVALID_BACKUP_CODE");
      }
      return;
    }

    throw new BadRequestError("Either totpCode or backupCode is required", "MFA_CODE_REQUIRED");
  }
}

export const mfaService = new MfaService();
