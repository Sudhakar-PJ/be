import { z } from "zod";

export const updateProfileSchema = z.object({
  body: z.object({
    fullName: z.string().trim().min(1).max(100).optional(),
    timezone: z.string().trim().min(1).max(50).optional(),
    locale: z.string().trim().min(2).max(10).optional(),
    avatarUrl: z.string().trim().url("Invalid avatar URL").max(500).nullable().optional(),
  }),
});

export const changePasswordSchema = z.object({
  body: z.object({
    currentPassword: z.string().min(1, "Current password is required"),
    newPassword: z
      .string()
      .min(8, "New password must be at least 8 characters")
      .max(128, "New password cannot exceed 128 characters"),
  }),
});

/** POST /users/me/email. SSO-only accounts leave out the password (a recent SSO sign-in counts). */
export const changeEmailSchema = z.object({
  body: z.object({
    newEmail: z
      .string()
      .trim()
      .email("Invalid email address")
      .max(255, "Email cannot exceed 255 characters"),
    currentPassword: z.string().min(1).optional(),
  }),
});

export type ChangeEmailInput = z.infer<typeof changeEmailSchema>["body"];

export const revokeSessionParamsSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid session ID"),
  }),
});

export const revokeOtherSessionsSchema = z.object({
  body: z
    .object({
      currentRefreshToken: z.string().min(1).optional(),
    })
    .optional(),
});

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>["body"];
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>["body"];

export interface UserProfileResponse {
  id: string;
  email: string;
  fullName: string;
  isVerified: boolean;
  timezone: string;
  locale: string;
  avatarUrl: string | null;
  createdAt: Date;
  /** False for SSO-only accounts: no password to change or re-enter. */
  hasPassword: boolean;
  /** TOTP turned on (set up and confirmed with a code). */
  mfaEnabled: boolean;
  /** Unused backup codes left; null while two-step verification is off. */
  backupCodesRemaining: number | null;
  /** New address waiting for its confirmation link to be used; null when none. */
  pendingEmail: string | null;
}

export interface SessionSummaryResponse {
  id: string;
  userAgent: string | null;
  ipAddress: string | null;
  deviceName: string | null;
  lastActiveAt: Date;
  createdAt: Date;
  expiresAt: Date;
  /** The session the request was made from. */
  current: boolean;
}

export const anonymizeAccountSchema = z.object({
  body: z.object({ currentPassword: z.string().min(1).max(256).optional() }).default({}),
});
