/**
 * Lifetimes of emailed single-use tokens. Shared by AuthService (which issues them) and
 * EmailService (which tells the user when they expire), so the two can't drift apart.
 */
export const EMAIL_VERIFICATION_TOKEN_HOURS = 24;
export const PASSWORD_RESET_TOKEN_MINUTES = 60;
export const EMAIL_CHANGE_TOKEN_HOURS = 24;

export const EMAIL_VERIFICATION_TOKEN_TTL_MS = EMAIL_VERIFICATION_TOKEN_HOURS * 60 * 60 * 1000;
export const PASSWORD_RESET_TOKEN_TTL_MS = PASSWORD_RESET_TOKEN_MINUTES * 60 * 1000;
export const EMAIL_CHANGE_TOKEN_TTL_MS = EMAIL_CHANGE_TOKEN_HOURS * 60 * 60 * 1000;
