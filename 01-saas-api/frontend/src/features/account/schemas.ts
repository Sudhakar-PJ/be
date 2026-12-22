import { z } from "zod";

/*
 * Response bodies of the account endpoints added in phase 2 (sessions, two-step
 * verification, email change). Kept here rather than in lib/api/responses.ts: only this
 * feature reads them.
 */

function envelope<T extends z.ZodType>(data: T) {
  return z.object({ status: z.literal("success"), data });
}

/** GET /users/me/sessions: one per signed-in browser or device. */
export const sessionSchema = z.object({
  id: z.string(),
  userAgent: z.string().nullable(),
  ipAddress: z.string().nullable(),
  deviceName: z.string().nullable(),
  lastActiveAt: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
  /** The session this browser is using. */
  current: z.boolean(),
});
export type AccountSession = z.infer<typeof sessionSchema>;
export const sessionsResponse = envelope(z.object({ sessions: z.array(sessionSchema) }));
export const revokedOthersResponse = envelope(z.object({ revokedCount: z.number() }));

/** POST /auth/mfa/totp/setup. Both fields are secrets: shown once, never cached. */
export const totpSetupResponse = envelope(
  z.object({ secret: z.string().min(1), otpauthUri: z.string().min(1) }),
);
/** POST /auth/mfa/backup-codes/generate. Shown once, never cached. */
export const backupCodesResponse = envelope(
  z.object({ backupCodes: z.array(z.string().min(1)).min(1) }),
);

/** POST /users/me/email (202): a link went to the new address. */
export const pendingEmailResponse = envelope(z.object({ pendingEmail: z.string() }));
