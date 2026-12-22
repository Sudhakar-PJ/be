// The sign-in's second step (MfaForm) hands these codes back to the page that owns it.

/**
 * Codes after which this challenge is spent: the only way on is to sign in again. The page
 * that owns the step says so above the sign-in form (`passwordRestartMessage` after a
 * password, `ssoErrorMessage` after single sign-on).
 */
export const MFA_RESTART_CODES: ReadonlySet<string> = new Set([
  "MFA_TOKEN_EXPIRED",
  "INVALID_MFA_TOKEN",
  "MFA_TOKEN_USED",
  "MFA_TOKEN_LOCKED",
  // Turned off (in another tab or by support) between the password and the code.
  "MFA_NOT_ENABLED",
]);

const PASSWORD_RESTART: Partial<Record<string, string>> = {
  MFA_TOKEN_EXPIRED: "Sign-in timed out. Enter your password again.",
  INVALID_MFA_TOKEN: "Sign-in timed out. Enter your password again.",
  MFA_TOKEN_USED: "That sign-in attempt was already used. Enter your password again.",
  MFA_TOKEN_LOCKED: "Too many incorrect codes. Enter your password again to get new attempts.",
  MFA_NOT_ENABLED: "Two-step verification was turned off for this account. Sign in again.",
};

/** What the password step says when the second step sent the user back to it. */
export function passwordRestartMessage(code: string): string {
  return PASSWORD_RESTART[code] ?? "Sign-in timed out. Enter your password again.";
}
