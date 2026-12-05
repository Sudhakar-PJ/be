import { type Request } from "express";
import { ForbiddenError, UnauthorizedError } from "../../lib/apiError";
import { verifyPassword } from "../../lib/crypto";
import { userRepository } from "../users/user.repository";

/** How recently an SSO-only (password-less) user must have signed in. */
export const REAUTH_MAX_AGE_MS = 10 * 60 * 1000;

/**
 * Step-up check for sensitive account actions (MFA setup, backup codes, erasure).
 *
 * A stolen 15-minute access token (e.g. via XSS) must not be enough to mint backup
 * codes, enroll an attacker's authenticator, or permanently erase the account.
 *  - Users with a password must re-enter it (`currentPassword`).
 *  - Password-less (SSO-only) users must have actively signed in within
 *    REAUTH_MAX_AGE_MS; refresh does not reset this (auth time is inherited).
 */
export async function assertRecentlyAuthenticated(
  req: Request,
  currentPassword: string | undefined,
): Promise<void> {
  const userId = req.user?.id;
  if (!userId) {
    throw new UnauthorizedError("Authentication required", "AUTH_REQUIRED");
  }

  const user = await userRepository.findById(userId);
  if (!user) {
    throw new UnauthorizedError("User not found", "UNAUTHORIZED");
  }

  if (user.password_hash) {
    if (!currentPassword) {
      throw new ForbiddenError(
        "Re-enter your current password to perform this action",
        "REAUTH_REQUIRED",
      );
    }
    const valid = await verifyPassword(user.password_hash, currentPassword);
    if (!valid) {
      throw new UnauthorizedError("Current password is incorrect", "INVALID_CREDENTIALS");
    }
    return;
  }

  const authTimeMs = req.auth?.authTimeMs ?? 0;
  if (Date.now() - authTimeMs > REAUTH_MAX_AGE_MS) {
    throw new ForbiddenError("Sign in again to perform this action", "REAUTH_REQUIRED");
  }
}
