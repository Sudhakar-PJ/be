import type { AuthUser, UserProfile } from "@/lib/api/responses";

/** GET /users/me's user, in the backend's wire format. */
export function userProfile(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: "0190c7e0-0000-7000-8000-0000000000a1",
    email: "priya@harborlabs.dev",
    fullName: "Priya Raman",
    isVerified: true,
    timezone: "UTC",
    locale: "en",
    avatarUrl: null,
    createdAt: "2026-11-02T09:30:00.000Z",
    hasPassword: true,
    mfaEnabled: false,
    backupCodesRemaining: null,
    pendingEmail: null,
    ...overrides,
  };
}

/** The user in signup, login and MFA-verify responses. */
export function authUser(overrides: Partial<AuthUser> = {}): AuthUser & { createdAt: string } {
  const { id, email, fullName, isVerified, createdAt } = userProfile();
  return { id, email, fullName, isVerified, createdAt, ...overrides };
}
