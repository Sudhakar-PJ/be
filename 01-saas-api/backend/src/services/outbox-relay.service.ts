import { logger } from "../config/logger";
import { AUDIT_CHAIN_STATEMENT_TIMEOUT_MS } from "../modules/audit/audit-timeouts";
import { auditService } from "../modules/audit/audit.service";
import { type CreateAuditLogInput } from "../modules/audit/audit.types";
import { type TaskAssignedPayload, type WelcomeEmailPayload } from "../jobs/contracts";
import {
  enqueueEmailChangeConfirmEmail,
  enqueueEmailChangeNoticeEmail,
  enqueuePasswordResetEmail,
  enqueueWorkspaceInvitationEmail,
  enqueueTaskAssignedNotification,
  enqueueVerificationEmail,
  enqueueWelcomeEmail,
} from "../jobs/queues";
import {
  OUTBOX_LEASE_SECONDS,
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
import {
  AuthTokenEmailPayload,
  type EmailChangeNoticePayload,
  type WorkspaceInvitationPayload,
} from "../jobs/contracts";

const RELAY_ENQUEUE_TIMEOUT_MS = 2000;
/**
 * audit.record is Postgres work (tenant chain lock + insert), not a Redis enqueue: it
 * can legitimately wait behind other chain writes. A timeout here does not cancel the
 * write, and the retry is idempotent (the audit id is the outbox event id), but a
 * short timeout would cause needless retries under load. The append raises its own
 * statement_timeout to AUDIT_CHAIN_STATEMENT_TIMEOUT_MS (the pool default of 10s would
 * otherwise cancel it first); this waits one second longer so Postgres decides first.
 */
const RELAY_AUDIT_TIMEOUT_MS = AUDIT_CHAIN_STATEMENT_TIMEOUT_MS + 1000;

function relayTimeoutFor(event: OutboxEventRecord): number {
  return event.event_type === "audit.record" ? RELAY_AUDIT_TIMEOUT_MS : RELAY_ENQUEUE_TIMEOUT_MS;
}

/**
 * A batch stops starting new events after this long and hands the rest back. The
 * slowest single event (RELAY_AUDIT_TIMEOUT_MS) plus its bookkeeping must still finish
 * inside the claim lease, or another relay reclaims rows this one is still working
 * through and dispatches them twice (duplicate emails / webhooks).
 */
export const DEFAULT_BATCH_TIME_BUDGET_MS = 60_000;

if (DEFAULT_BATCH_TIME_BUDGET_MS + 2 * RELAY_AUDIT_TIMEOUT_MS >= OUTBOX_LEASE_SECONDS * 1000) {
  throw new Error("Outbox batch time budget leaves too little headroom inside the claim lease");
}

/**
 * Audit intents are Postgres work that can wait on the tenant chain lock; emails and
 * webhook fan-outs are quick, user-visible Redis enqueues. Run the latter first so a
 * slow audit write never delays e.g. a password-reset email claimed in the same batch.
 * Stable: created_at order is kept within each group.
 */
function dispatchOrder(events: OutboxEventRecord[]): OutboxEventRecord[] {
  return [
    ...events.filter((e) => e.event_type !== "audit.record"),
    ...events.filter((e) => e.event_type === "audit.record"),
  ];
}

export interface OutboxRelayOptions {
  batchTimeBudgetMs?: number;
  /** Injectable clock (ms), for tests. */
  now?: () => number;
}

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
  /** The whole coalesced run: the current batch plus any reruns requested meanwhile. */
  private activeRun: Promise<void> | null = null;
  private rerunRequested = false;

  private readonly batchTimeBudgetMs: number;
  private readonly now: () => number;

  constructor(
    private readonly repo: OutboxRepository = outboxRepository,
    private readonly webhookDispatcher: WebhookDispatcherService = webhookDispatcherService,
    options: OutboxRelayOptions = {},
  ) {
    this.batchTimeBudgetMs = options.batchTimeBudgetMs ?? DEFAULT_BATCH_TIME_BUDGET_MS;
    this.now = options.now ?? Date.now;
  }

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
   * Resolves only after a batch that started after this call has finished, so events
   * committed before the call have been relayed (a caller joining a run in progress
   * waits for the rerun it requested, not just the batch that was already running).
   */
  async trigger(): Promise<void> {
    if (this.activeRun) {
      this.rerunRequested = true;
      await this.activeRun;
      return;
    }

    this.activeRun = (async () => {
      do {
        this.rerunRequested = false;
        this.activeBatch = this.processBatch();
        try {
          await this.activeBatch;
        } finally {
          this.activeBatch = null;
        }
      } while (this.rerunRequested);
    })();
    try {
      await this.activeRun;
    } finally {
      this.activeRun = null;
    }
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
    const ordered = dispatchOrder(events);
    const deadline = this.now() + this.batchTimeBudgetMs;

    for (const [index, event] of ordered.entries()) {
      if (this.now() >= deadline) {
        const remaining = ordered.slice(index).map((e) => e.id);
        logger.warn(
          { released: remaining.length, budgetMs: this.batchTimeBudgetMs },
          "Outbox batch time budget used up; handing unstarted events back",
        );
        try {
          await this.repo.releaseClaims(remaining);
        } catch (err) {
          // Not fatal: the lease expires and they are reclaimed anyway.
          logger.debug(
            { err: err instanceof Error ? err.message : String(err) },
            "Failed to release outbox claims (lease expiry will recover them)",
          );
        }
        break;
      }

      try {
        await withRelayTimeout(this.dispatchEvent(event), relayTimeoutFor(event));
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

      case "job.email_change_confirm": {
        const payload = event.payload as unknown as AuthTokenEmailPayload;
        await enqueueEmailChangeConfirmEmail(payload, { jobId: event.id });
        break;
      }

      case "job.email_change_notice": {
        const payload = event.payload as unknown as EmailChangeNoticePayload;
        await enqueueEmailChangeNoticeEmail(payload, { jobId: event.id });
        break;
      }

      case "job.workspace_invitation": {
        const payload = event.payload as unknown as WorkspaceInvitationPayload;
        await enqueueWorkspaceInvitationEmail(payload, { jobId: event.id });
        break;
      }

      case "audit.record": {
        const payload = event.payload as unknown as CreateAuditLogInput;
        // The outbox event id doubles as the audit entry id, so a retry after a
        // timeout or crash finds the entry already chained instead of appending twice.
        await auditService.recordEvent(
          { ...payload, id: event.id },
          { outboxEvent: { id: event.id, createdAt: event.created_at } },
        );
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

    // Pruning of processed/failed events is done by RetentionService (worker process).
    this.pollTimer = setInterval(() => {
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
