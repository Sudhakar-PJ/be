import { z } from "zod";

export const signupSchema = z.object({
  body: z.object({
    email: z
      .string()
      .trim()
      .email("Invalid email address")
      .max(255, "Email cannot exceed 255 characters"),
    password: z
      .string()
      .min(8, "Password must be at least 8 characters")
      .max(128, "Password cannot exceed 128 characters"),
    fullName: z
      .string()
      .trim()
      .min(1, "Full name is required")
      .max(100, "Full name cannot exceed 100 characters"),
  }),
});

export const loginSchema = z.object({
  body: z.object({
    email: z.string().trim().email("Invalid email address"),
    password: z.string().min(1, "Password is required"),
  }),
});

export const refreshTokenSchema = z.object({
  body: z
    .object({
      refreshToken: z.string().min(1, "Refresh token is required").optional(),
    })
    .optional(),
});

export const resendVerificationSchema = z.object({
  body: z.object({
    email: z.string().trim().email("Invalid email address"),
  }),
});

export const verifyEmailSchema = z.object({
  body: z.object({
    token: z.string().trim().min(1, "Verification token is required"),
  }),
});

export const confirmEmailChangeSchema = z.object({
  body: z.object({
    token: z.string().trim().min(1, "Token is required"),
  }),
});

export const forgotPasswordSchema = z.object({
  body: z.object({
    email: z.string().trim().email("Invalid email address"),
  }),
});

export const resetPasswordSchema = z.object({
  body: z.object({
    token: z.string().trim().min(1, "Reset token is required"),
    newPassword: z
      .string()
      .min(8, "Password must be at least 8 characters")
      .max(128, "Password cannot exceed 128 characters"),
  }),
});

export type ResendVerificationInput = z.infer<typeof resendVerificationSchema>["body"];
export type VerifyEmailInput = z.infer<typeof verifyEmailSchema>["body"];
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>["body"];
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>["body"];

export type SignupInput = z.infer<typeof signupSchema>["body"];
export type LoginInput = z.infer<typeof loginSchema>["body"];

export interface UserResponse {
  id: string;
  email: string;
  fullName: string;
  isVerified: boolean;
  createdAt: Date;
}

export interface AuthResponse {
  user: UserResponse;
  accessToken: string;
  refreshToken?: string;
}

/** Step-up re-auth: required when the account has a password (see reauth.ts). */
const currentPasswordField = z.string().min(1).max(256).optional();

export const reauthOnlySchema = z.object({
  body: z.object({ currentPassword: currentPasswordField }).default({}),
});

export const enableTotpSchema = z.object({
  body: z.object({
    currentPassword: currentPasswordField,
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/, "TOTP code must be 6 digits"),
  }),
});

/** SSO-only accounts leave out `password`: a recent sign-in counts instead (REAUTH_REQUIRED). */
export const disableTotpSchema = z.object({
  body: z.object({
    password: currentPasswordField,
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/, "TOTP code must be 6 digits"),
  }),
});

export const verifyMfaSchema = z.object({
  body: z
    .object({
      mfaToken: z.string().min(1, "MFA token is required"),
      totpCode: z
        .string()
        .trim()
        .regex(/^\d{6}$/, "TOTP code must be 6 digits")
        .optional(),
      backupCode: z.string().trim().min(1).optional(),
    })
    .refine((data) => Boolean(data.totpCode || data.backupCode), {
      message: "Either totpCode or backupCode is required",
    }),
});
