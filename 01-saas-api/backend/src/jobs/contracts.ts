import { z } from "zod";

/**
 * Common metadata envelope required for all asynchronous jobs.
 * Ensures distributed tracing (correlationId) and multi-tenancy (tenantId)
 * survive across process and queue boundaries.
 */
export const JobMetadataSchema = z.object({
  correlationId: z.string().uuid(),
  tenantId: z.string().uuid().optional(),
  actorId: z.string().uuid().optional(),
  enqueuedAt: z.string().datetime(),
});
export type JobMetadata = z.infer<typeof JobMetadataSchema>;

/**
 * Job names for queues.
 */
export const JobName = {
  TASK_ASSIGNED: "task:assigned",
  WELCOME_EMAIL: "email:welcome",
  EMAIL_VERIFICATION: "email:verification",
  PASSWORD_RESET: "email:password-reset",
  WORKSPACE_INVITATION: "email:workspace-invitation",
  EMAIL_CHANGE_CONFIRM: "email:email-change-confirm",
  EMAIL_CHANGE_NOTICE: "email:email-change-notice",
  WEBHOOK_DELIVERY: "webhook:delivery",
} as const;

export type JobNameType = (typeof JobName)[keyof typeof JobName];

/**
 * Task Assigned Job Payload
 */
export const TaskAssignedPayloadSchema = JobMetadataSchema.extend({
  tenantId: z.string().uuid(),
  taskId: z.string().uuid(),
  taskNumber: z.number().int().positive(),
  taskTitle: z.string().min(1),
  projectId: z.string().uuid(),
  assigneeId: z.string().uuid(),
  assigneeEmail: z.string().email(),
  assignerName: z.string().min(1),
});
export type TaskAssignedPayload = z.infer<typeof TaskAssignedPayloadSchema>;

/**
 * Welcome Email Job Payload
 */
export const WelcomeEmailPayloadSchema = JobMetadataSchema.extend({
  userId: z.string().uuid(),
  email: z.string().email(),
  name: z.string().min(1),
});
export type WelcomeEmailPayload = z.infer<typeof WelcomeEmailPayloadSchema>;

/**
 * Email Verification & Password Reset Job Payload
 */
export const AuthTokenEmailPayloadSchema = JobMetadataSchema.extend({
  userId: z.string().uuid(),
  email: z.string().email(),
  name: z.string().min(1),
  /**
   * Envelope-encrypted (AES-256-GCM) one-time token, bound to `authTokenAad(userId)`.
   * The raw token must never sit in outbox_events or Redis/BullMQ job data: anyone
   * with DB, backup, or Redis read access could otherwise take over the account.
   * Only the email sender decrypts it, at the last moment.
   */
  tokenEnvelope: z.string().startsWith("v1:"),
});
export type AuthTokenEmailPayload = z.infer<typeof AuthTokenEmailPayloadSchema>;

/**
 * Tells the account's current address about an email change: when it's requested (the
 * link went to the new address) and when it's done. Carries no link and no new address.
 */
export const EmailChangeNoticePayloadSchema = JobMetadataSchema.extend({
  userId: z.string().uuid(),
  email: z.string().email(),
  name: z.string().min(1),
  stage: z.enum(["requested", "completed"]),
});
export type EmailChangeNoticePayload = z.infer<typeof EmailChangeNoticePayloadSchema>;

/**
 * Outbound Webhook Delivery Job Payload.
 * Note: We intentionally do NOT put the plaintext `secret` or `url` inside Redis
 * unless needed; instead, the worker fetches fresh subscription state from Postgres
 * so revoked/disabled/rotated subscriptions take effect immediately!
 */
/**
 * Invitation email job. Deliberately carries no email address or names: the worker looks the
 * invitation up at send time, so a revoked, accepted, expired or GDPR-deleted invitation is
 * never emailed, and no PII sits in the outbox or the queue.
 */
export const WorkspaceInvitationPayloadSchema = JobMetadataSchema.extend({
  tenantId: z.string().uuid(),
  invitationId: z.string().uuid(),
  tokenEnvelope: z.string().startsWith("v1:"),
});
export type WorkspaceInvitationPayload = z.infer<typeof WorkspaceInvitationPayloadSchema>;

export const WebhookDeliveryPayloadSchema = JobMetadataSchema.extend({
  tenantId: z.string().uuid(),
  deliveryId: z.string().uuid(),
  subscriptionId: z.string().uuid(),
  event: z.string().min(1),
  payload: z.record(z.unknown()),
});
export type WebhookDeliveryPayload = z.infer<typeof WebhookDeliveryPayloadSchema>;

/**
 * Queue Names in BullMQ
 */
export const QUEUE_NAMES = {
  NOTIFICATIONS: "notifications",
  WEBHOOKS: "webhooks",
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];
