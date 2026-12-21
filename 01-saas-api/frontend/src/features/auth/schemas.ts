import { z } from "zod";

// Limits match the backend's request schemas (src/modules/auth/auth.schemas.ts).

const email = z
  .string()
  .trim()
  .min(1, "Enter your email address")
  .max(255, "Use an email address of 255 characters or fewer")
  .pipe(z.email("Enter an email address like name@company.com"));

/** A new password: sign-up and reset. Never trimmed: spaces are part of a password. */
export const newPassword = z
  .string()
  .min(8, "Use at least 8 characters")
  .max(128, "Use 128 characters or fewer");

export const loginSchema = z.object({
  email,
  password: z.string().min(1, "Enter your password"),
});
export type LoginValues = z.infer<typeof loginSchema>;

export const signupSchema = z.object({
  fullName: z.string().trim().min(1, "Enter your name").max(100, "Use 100 characters or fewer"),
  email,
  password: newPassword,
});
export type SignupValues = z.infer<typeof signupSchema>;

export const totpSchema = z.object({
  totpCode: z.string().regex(/^\d{6}$/, "Enter the 6-digit code from your authenticator app"),
});
export type TotpValues = z.infer<typeof totpSchema>;

export const backupCodeSchema = z.object({
  backupCode: z.string().trim().min(1, "Enter one of your backup codes"),
});
export type BackupCodeValues = z.infer<typeof backupCodeSchema>;

export const emailSchema = z.object({ email });
export type EmailValues = z.infer<typeof emailSchema>;

export const resetPasswordSchema = z.object({ newPassword });
export type ResetPasswordValues = z.infer<typeof resetPasswordSchema>;
