/** "Chrome on Windows" from a user agent; null when it says nothing useful. */
export function describeDevice(userAgent: string | null): string | null {
  if (!userAgent) return null;
  const browser = /Edg\//.test(userAgent)
    ? "Edge"
    : /OPR\/|Opera/.test(userAgent)
      ? "Opera"
      : /Firefox\//.test(userAgent)
        ? "Firefox"
        : /Chrome\/|CriOS\//.test(userAgent)
          ? "Chrome"
          : /Safari\//.test(userAgent)
            ? "Safari"
            : null;
  const os = /iPhone|iPad|iPod/.test(userAgent)
    ? "iOS"
    : /Android/.test(userAgent)
      ? "Android"
      : /Windows/.test(userAgent)
        ? "Windows"
        : /Mac OS X|Macintosh/.test(userAgent)
          ? "macOS"
          : /CrOS/.test(userAgent)
            ? "ChromeOS"
            : /Linux/.test(userAgent)
              ? "Linux"
              : null;
  if (browser && os) return `${browser} on ${os}`;
  return browser ?? os ?? null;
}

/** What each security event means, in words. Unknown types show as they come. */
const EVENTS: Record<string, { label: string; warn?: boolean }> = {
  "auth.signup": { label: "Account created" },
  "auth.login_succeeded": { label: "Signed in" },
  "auth.login_failed": { label: "Sign-in failed: wrong password", warn: true },
  "auth.mfa_failed": { label: "Sign-in failed: wrong two-step code", warn: true },
  "auth.email_verified": { label: "Email confirmed" },
  "auth.email_change_requested": { label: "Email change requested" },
  "auth.email_changed": { label: "Email changed", warn: true },
  "auth.password_changed": { label: "Password changed" },
  "auth.password_reset_requested": { label: "Password reset link sent" },
  "auth.password_reset_completed": { label: "Password reset" },
  "auth.mfa_enabled": { label: "Two-step verification turned on" },
  "auth.mfa_disabled": { label: "Two-step verification turned off", warn: true },
  "auth.backup_codes_regenerated": { label: "New backup codes made" },
  "auth.session_revoked": { label: "A session was signed out" },
  "auth.other_sessions_revoked": { label: "Other sessions signed out" },
  "auth.refresh_token_reuse_detected": {
    label: "A stolen session was suspected: every session was signed out",
    warn: true,
  },
  "auth.sso_identity_linked": { label: "Single sign-on linked" },
};

export function describeEvent(eventType: string): { label: string; warn: boolean } {
  const known = EVENTS[eventType];
  return known
    ? { label: known.label, warn: known.warn ?? false }
    : { label: eventType, warn: false };
}
