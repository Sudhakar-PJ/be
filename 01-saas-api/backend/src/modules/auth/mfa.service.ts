import { redis } from "../../config/redis";
import { BadRequestError, UnauthorizedError } from "../../lib/apiError";
import { hashToken, verifyPassword } from "../../lib/crypto";
import { decryptSecret, encryptSecret } from "../../lib/envelope-encryption";
import {
  buildOtpAuthUri,
  generateBackupCodes,
  generateTotpSecret,
  verifyTotpCode,
} from "../../lib/totp";
import { userRepository } from "../users/user.repository";
import { mfaRepository } from "./mfa.repository";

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
    return plainCodes;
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
