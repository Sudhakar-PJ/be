import { logger } from "../config/logger";
import { type TaskAssignedPayload, type WelcomeEmailPayload } from "../jobs/contracts";
import {
  enqueuePasswordResetEmail,
  enqueueTaskAssignedNotification,
  enqueueVerificationEmail,
  enqueueWelcomeEmail,
} from "../jobs/queues";
import {
  outboxRepository,
  type OutboxEventRecord,
  type OutboxRepository,
} from "../modules/outbox/outbox.repository";
import {
  webhookDispatcherService,
  type DispatchWebhookEventInput,
  type WebhookDispatcherService,
} from "./webhook-dispatcher.service";
import { outboxEventsFailedTotal } from "../metrics/queue.metrics";
import { AuthTokenEmailPayload } from "../jobs/contracts";

const RELAY_ENQUEUE_TIMEOUT_MS = 2000;

async function withRelayTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Outbox relay timed out after ${timeoutMs}ms waiting for Redis/BullMQ`));
    }, timeoutMs);
    timer.unref();
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    clearTimeout(timer!);
  }
}

export class OutboxRelayService {
  private pollTimer: NodeJS.Timeout | null = null;
  private activeBatch: Promise<number> | null = null;
  private rerunRequested = false;
  private lastPrunedAt = 0;

  constructor(
    private readonly repo: OutboxRepository = outboxRepository,
    private readonly webhookDispatcher: WebhookDispatcherService = webhookDispatcherService,
  ) {}

  kick(): void {
    void this.trigger().catch((err: unknown) => {
      logger.debug(
        { err: err instanceof Error ? err.message : String(err) },
        "Background outbox kick aborted",
      );
    });
  }

  /**
   * Best-effort immediate kick after a DB transaction commits.
   * Coalesces concurrent triggers and re-runs once if new rows arrive mid-batch.
   */
  async trigger(): Promise<void> {
    if (this.activeBatch) {
      this.rerunRequested = true;
      await this.activeBatch;
      return;
    }

    do {
      this.rerunRequested = false;
      this.activeBatch = this.processBatch();
      try {
        await this.activeBatch;
      } finally {
        this.activeBatch = null;
      }
    } while (this.rerunRequested);
  }

  /**
   * Claims and relays up to `batchSize` pending outbox events into BullMQ.
   * Returns the number of events successfully relayed.
   */
  async processBatch(batchSize = 50): Promise<number> {
    const events = await this.repo.claimBatch(batchSize);
    if (events.length === 0) {
      return 0;
    }

    let relayedCount = 0;

    for (const event of events) {
      try {
        await withRelayTimeout(this.dispatchEvent(event), RELAY_ENQUEUE_TIMEOUT_MS);
        await this.repo.markProcessed(event.id);
        relayedCount++;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.error(
          { err: message, outboxEventId: event.id, eventType: event.event_type },
          "Outbox relay failed to enqueue event; scheduling retry",
        );
        try {
          const newStatus = await this.repo.markFailedAttempt(event.id, message);
          if (newStatus === "FAILED") {
            outboxEventsFailedTotal.inc({ event_type: event.event_type });
            logger.error(
              { outboxEventId: event.id, eventType: event.event_type },
              "Outbox event exhausted max_attempts and transitioned to FAILED",
            );
          }
        } catch (markErr) {
          logger.debug(
            {
              err: markErr instanceof Error ? markErr.message : String(markErr),
              outboxEventId: event.id,
            },
            "Failed to record outbox retry attempt (pool may be closing)",
          );
        }
      }
    }

    return relayedCount;
  }

  private async dispatchEvent(event: OutboxEventRecord): Promise<void> {
    switch (event.event_type) {
      case "job.welcome_email": {
        const payload = event.payload as unknown as WelcomeEmailPayload;
        await enqueueWelcomeEmail(payload, { jobId: event.id });
        break;
      }

      case "job.task_assigned": {
        const payload = event.payload as unknown as TaskAssignedPayload;
        await enqueueTaskAssignedNotification(payload, { jobId: event.id });
        break;
      }

      case "webhook.fanout": {
        const payload = event.payload as unknown as DispatchWebhookEventInput;
        await this.webhookDispatcher.dispatch({
          ...payload,
          outboxEventId: event.id,
          throwOnFailure: true,
        });
        break;
      }

      case "job.email_verification": {
        const payload = event.payload as unknown as AuthTokenEmailPayload;
        await enqueueVerificationEmail(payload, { jobId: event.id });
        break;
      }

      case "job.password_reset": {
        const payload = event.payload as unknown as AuthTokenEmailPayload;
        await enqueuePasswordResetEmail(payload, { jobId: event.id });
        break;
      }

      default:
        throw new Error(`Unsupported outbox event_type: ${String(event.event_type)}`);
    }
  }

  /**
   * Starts background polling in the standalone worker process to guarantee
   * crash recovery and retry delivery after Redis outages.
   */
  startPolling(intervalMs = 1000): void {
    if (this.pollTimer) return;

    const ONE_HOUR_MS = 60 * 60 * 1000;
    this.pollTimer = setInterval(() => {
      if (Date.now() - this.lastPrunedAt >= ONE_HOUR_MS) {
        this.lastPrunedAt = Date.now();
        void this.repo.pruneProcessed(7).catch((err: unknown) => {
          logger.warn(
            { err: err instanceof Error ? err.message : String(err) },
            "Periodic outbox pruning failed",
          );
        });
      }

      void this.trigger().catch((err: unknown) => {
        logger.error(
          { err: err instanceof Error ? err.message : String(err) },
          "Outbox relay polling cycle failed",
        );
      });
    }, intervalMs);
    this.pollTimer.unref();
    logger.info({ intervalMs }, "Outbox relay poller started");
  }

  async stopPolling(): Promise<void> {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.activeBatch) {
      await this.activeBatch;
    }
    logger.info("Outbox relay poller stopped cleanly");
  }
}

export const outboxRelayService = new OutboxRelayService();
