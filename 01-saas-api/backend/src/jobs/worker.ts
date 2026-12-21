import { Worker, Job } from "bullmq";
import { env } from "../config/env";
import { logger } from "../config/logger";
import { asyncLocalStorage } from "../lib/context";
import { emailService } from "../services/email.service";
import { webhookDeliveryService } from "../services/webhook-delivery.service";
import {
  QUEUE_NAMES,
  JobName,
  TaskAssignedPayload,
  TaskAssignedPayloadSchema,
  WelcomeEmailPayload,
  WelcomeEmailPayloadSchema,
  WebhookDeliveryPayload,
  WebhookDeliveryPayloadSchema,
} from "./contracts";
import http from "http";
import { shutdownTelemetry } from "../config/telemetry";
import { register } from "../metrics/registry";
import { outboxRelayService } from "../services/outbox-relay.service";
import { retentionService } from "../services/retention.service";
import { bullmqJobDurationSeconds } from "../metrics/queue.metrics";
import {
  AuthTokenEmailPayload,
  AuthTokenEmailPayloadSchema,
  EmailChangeNoticePayloadSchema,
  WorkspaceInvitationPayload,
  WorkspaceInvitationPayloadSchema,
} from "./contracts";
import { tenantRepository } from "../modules/tenants/tenant.repository";

/**
 * Worker Processor: Routes incoming notification jobs to the appropriate domain service.
 * Enforces AsyncLocalStorage context re-hydration so that all downstream
 * logging carries the originating HTTP request's correlationId and tenantId.
 */
export async function processNotificationJob(job: Job): Promise<void> {
  const start = process.hrtime.bigint();
  const metadata = {
    correlationId: (job.data as { correlationId?: string }).correlationId ?? "unknown",
    tenantId: (job.data as { tenantId?: string }).tenantId ?? "unknown",
    userId: (job.data as { actorId?: string }).actorId,
  };

  try {
    await asyncLocalStorage.run(metadata, async () => {
      logger.info(
        {
          jobId: job.id,
          jobName: job.name,
          attempt: job.attemptsMade + 1,
        },
        "Processing background job",
      );

      // The job id is the outbox event id: stable across retries, so the email provider can
      // de-duplicate a send whose first attempt timed out after it was accepted.
      const sendOptions = job.id ? { idempotencyKey: job.id } : {};

      switch (job.name) {
        case JobName.TASK_ASSIGNED: {
          const payload: TaskAssignedPayload = TaskAssignedPayloadSchema.parse(job.data);
          await emailService.sendTaskAssignedEmail(payload, sendOptions);
          break;
        }

        case JobName.WELCOME_EMAIL: {
          const payload: WelcomeEmailPayload = WelcomeEmailPayloadSchema.parse(job.data);
          await emailService.sendWelcomeEmail(payload, sendOptions);
          break;
        }

        case JobName.EMAIL_VERIFICATION: {
          const payload: AuthTokenEmailPayload = AuthTokenEmailPayloadSchema.parse(job.data);
          await emailService.sendVerificationEmail(payload, sendOptions);
          break;
        }

        case JobName.PASSWORD_RESET: {
          const payload: AuthTokenEmailPayload = AuthTokenEmailPayloadSchema.parse(job.data);
          await emailService.sendPasswordResetEmail(payload, sendOptions);
          break;
        }

        case JobName.EMAIL_CHANGE_CONFIRM: {
          const payload = AuthTokenEmailPayloadSchema.parse(job.data);
          await emailService.sendEmailChangeConfirmEmail(payload, sendOptions);
          break;
        }

        case JobName.EMAIL_CHANGE_NOTICE: {
          const payload = EmailChangeNoticePayloadSchema.parse(job.data);
          await emailService.sendEmailChangeNoticeEmail(payload, sendOptions);
          break;
        }

        case JobName.WORKSPACE_INVITATION: {
          const payload: WorkspaceInvitationPayload = WorkspaceInvitationPayloadSchema.parse(
            job.data,
          );
          const invitation = await tenantRepository.findPendingInvitationForEmail(
            payload.tenantId,
            payload.invitationId,
          );
          if (!invitation) {
            logger.info(
              { invitationId: payload.invitationId },
              "Invitation no longer pending (revoked, accepted, expired or deleted); email skipped",
            );
            break;
          }
          await emailService.sendWorkspaceInvitationEmail(
            payload,
            {
              email: invitation.email,
              workspaceName: invitation.workspace_name,
              inviterName: invitation.inviter_name,
              role: invitation.role,
              expiresAt: invitation.expires_at,
            },
            sendOptions,
          );
          break;
        }

        default:
          logger.error({ jobName: job.name, jobId: job.id }, "Unrecognized job name encountered");
          throw new Error(`Unrecognized job name: ${job.name}`);
      }

      logger.info({ jobId: job.id, jobName: job.name }, "Background job processed successfully");
    });

    const durationSec = Number(process.hrtime.bigint() - start) / 1e9;
    bullmqJobDurationSeconds.observe(
      { queue: QUEUE_NAMES.NOTIFICATIONS, job_name: job.name, status: "completed" },
      durationSec,
    );
  } catch (err) {
    const durationSec = Number(process.hrtime.bigint() - start) / 1e9;
    bullmqJobDurationSeconds.observe(
      { queue: QUEUE_NAMES.NOTIFICATIONS, job_name: job.name, status: "failed" },
      durationSec,
    );
    throw err;
  }
}

/**
 * Webhook Worker Processor: Executes outbound HTTP deliveries with HMAC signatures,
 * audit logging, and circuit breaker protection.
 */
export async function processWebhookJob(job: Job): Promise<void> {
  const start = process.hrtime.bigint();
  const metadata = {
    correlationId: (job.data as { correlationId?: string }).correlationId ?? "unknown",
    tenantId: (job.data as { tenantId?: string }).tenantId ?? "unknown",
    userId: (job.data as { actorId?: string }).actorId,
  };

  try {
    await asyncLocalStorage.run(metadata, async () => {
      const attemptNumber = job.attemptsMade + 1;
      const maxAttempts = job.opts.attempts ?? 5;

      logger.info(
        {
          jobId: job.id,
          jobName: job.name,
          attempt: attemptNumber,
          maxAttempts,
        },
        "Processing webhook delivery job",
      );

      if (job.name !== JobName.WEBHOOK_DELIVERY) {
        logger.error({ jobName: job.name, jobId: job.id }, "Unrecognized webhook job name");
        throw new Error(`Unrecognized webhook job name: ${job.name}`);
      }

      const payload: WebhookDeliveryPayload = WebhookDeliveryPayloadSchema.parse(job.data);
      await webhookDeliveryService.deliver(payload, attemptNumber, maxAttempts);
    });

    const durationSec = Number(process.hrtime.bigint() - start) / 1e9;
    bullmqJobDurationSeconds.observe(
      { queue: QUEUE_NAMES.WEBHOOKS, job_name: job.name, status: "completed" },
      durationSec,
    );
  } catch (err) {
    const durationSec = Number(process.hrtime.bigint() - start) / 1e9;
    bullmqJobDurationSeconds.observe(
      { queue: QUEUE_NAMES.WEBHOOKS, job_name: job.name, status: "failed" },
      durationSec,
    );
    throw err;
  }
}

/**
 * Notification Worker instance:
 * - concurrency: 5 parallel jobs per worker instance
 */
export const notificationWorker = new Worker(QUEUE_NAMES.NOTIFICATIONS, processNotificationJob, {
  connection: {
    url: env.REDIS_URL,
    maxRetriesPerRequest: null,
  },
  concurrency: 5,
});

/**
 * Webhook Worker instance (Bulkhead isolated from email notifications):
 * - concurrency: 10 parallel outbound HTTP deliveries per worker instance
 */
export const webhookWorker = new Worker(QUEUE_NAMES.WEBHOOKS, processWebhookJob, {
  connection: {
    url: env.REDIS_URL,
    maxRetriesPerRequest: null,
  },
  concurrency: 10,
});

// Worker Lifecycle Event Listeners
for (const [name, worker] of [
  ["NotificationWorker", notificationWorker],
  ["WebhookWorker", webhookWorker],
] as const) {
  worker.on("completed", (job: Job) => {
    logger.info({ worker: name, jobId: job.id, jobName: job.name }, "Worker: Job completed");
  });

  worker.on("failed", (job: Job | undefined, err: Error) => {
    logger.error(
      {
        worker: name,
        jobId: job?.id,
        jobName: job?.name,
        attempt: job ? job.attemptsMade : "unknown",
        err: err.message,
      },
      "Worker: Job attempt failed",
    );
  });

  worker.on("error", (err: Error) => {
    logger.error({ worker: name, err: err.message }, "Worker encountered a critical error");
  });
}

/**
 * Standalone Worker Process Runner & Graceful Shutdown
 */
export async function startWorker(): Promise<void> {
  logger.info("🚀 Background Worker processes initialized (notifications + webhooks + outbox)...");
  outboxRelayService.startPolling(1000);
  // Hourly purge of expired sessions/tokens/outbox rows/delivery logs (one replica at a time).
  retentionService.start();

  const workerMetricsServer = http.createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/metrics") {
      try {
        res.statusCode = 200;
        res.setHeader("Content-Type", register.contentType);
        res.end(await register.metrics());
      } catch (err) {
        logger.error({ err }, "Failed to collect worker Prometheus metrics");
        res.statusCode = 500;
        res.end("Internal Server Error");
      }
      return;
    }

    res.statusCode = 404;
    res.end("Not Found");
  });

  workerMetricsServer.listen(env.WORKER_METRICS_PORT, () => {
    logger.info(
      { metricsPort: env.WORKER_METRICS_PORT },
      `📊 Worker metrics server listening on :${env.WORKER_METRICS_PORT}/metrics`,
    );
  });

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "Shutting down workers gracefully...");
    try {
      await Promise.all([
        outboxRelayService.stopPolling(),
        retentionService.stop(),
        notificationWorker.close(),
        webhookWorker.close(),
        new Promise<void>((resolve) => {
          workerMetricsServer.close(() => resolve());
        }),
      ]);
      await shutdownTelemetry();
      logger.info("All workers closed cleanly");
      process.exit(0);
    } catch (err) {
      logger.error({ err }, "Error during worker shutdown");
      process.exit(1);
    }
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

// Auto-start worker when run directly from CLI (e.g. `npm run worker`)
if (require.main === module) {
  startWorker().catch((err) => {
    logger.fatal({ err }, "Fatal worker startup failure");
    process.exit(1);
  });
}
