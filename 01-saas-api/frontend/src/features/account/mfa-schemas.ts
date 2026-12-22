import { z } from "zod";

export const passwordField = z.string().min(1, "Enter your password");
export const codeField = z.string().regex(/^\d{6}$/, "Enter the 6-digit code from your app");

/** Wrong or reused codes, on the code field. */
export const CODE_MESSAGES = {
  INVALID_MFA_CODE: "That code didn't work. Enter the code your app shows now.",
  MFA_CODE_REPLAYED: "That code was already used. Wait for the next one, then enter it.",
} as const;
