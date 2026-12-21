import { type PoolClient } from "pg";
import { uuidv7 } from "uuidv7";
import { pool, withTransaction } from "../../config/database";

export type OutboxEventType =
  | "webhook.fanout"
  | "job.task_assigned"
  | "job.welcome_email"
  | "job.email_verification"
  | "job.password_reset"
  | "job.workspace_invitation"
  | "job.email_change_confirm"
  | "job.email_change_notice"
  | "audit.record";
export type OutboxStatus = "PENDING" | "PROCESSING" | "PROCESSED" | "FAILED";

export interface OutboxEventRecord {
  id: string;
  tenant_id: string | null;
  event_type: OutboxEventType;
  payload: Record<string, unknown>;
  status: OutboxStatus;
  attempts: number;
  max_attempts: number;
  next_attempt_at: Date;
  last_error: string | null;
  processed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

/**
 * How long a PROCESSING claim is honoured before another relay may reclaim it. The
 * relay stops starting new events well before this (see OutboxRelayService), so a
 * slow batch is handed back instead of being reclaimed and dispatched twice.
 */
export const OUTBOX_LEASE_SECONDS = 120;

export interface PendingAuditIntent {
  id: string;
  payload: Record<string, unknown>;
}

export interface CreateOutboxEventInput {
  id?: string | undefined;
  tenantId?: string | null | undefined;
  eventType: OutboxEventType;
  payload: Record<string, unknown>;
  maxAttempts?: number | undefined;
}

export class OutboxRepository {
  /**
   * Inserts an outbox event, using the caller's PoolClient so it commits
   * atomically inside the exact same ACID transaction as the domain mutation.
   */
  async insert(input: CreateOutboxEventInput, client?: PoolClient): Promise<OutboxEventRecord> {
    const id = input.id ?? uuidv7();
    const sql = `
      INSERT INTO outbox_events (id, tenant_id, event_type, payload, max_attempts)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING id, tenant_id, event_type, payload, status, attempts, max_attempts,
                next_attempt_at, last_error, processed_at, created_at, updated_at;
    `;
    const db = client ?? pool;
    const result = await db.query<OutboxEventRecord>(sql, [
      id,
      input.tenantId ?? null,
      input.eventType,
      JSON.stringify(input.payload),
      input.maxAttempts ?? 10,
    ]);

    const row = result.rows[0];
    if (!row) {
      throw new Error("Failed to insert outbox event record");
    }
    return row;
  }

  /**
   * Atomically claims a batch of ready PENDING events (or PROCESSING claims older than
   * OUTBOX_LEASE_SECONDS)
   * using FOR UPDATE SKIP LOCKED so concurrent relay workers never contend or double-claim.
   */
  async claimBatch(limit = 50): Promise<OutboxEventRecord[]> {
    return withTransaction(async (client) => {
      const sql = `
        WITH claimed AS (
          SELECT id
          FROM outbox_events
          WHERE (
            (status = 'PENDING' AND next_attempt_at <= CURRENT_TIMESTAMP)
            OR (status = 'PROCESSING' AND updated_at < CURRENT_TIMESTAMP - ($2 * INTERVAL '1 second'))
          )
          ORDER BY created_at ASC
          LIMIT $1
          FOR UPDATE SKIP LOCKED
        )
        UPDATE outbox_events o
        SET status = 'PROCESSING', updated_at = CURRENT_TIMESTAMP
        FROM claimed
        WHERE o.id = claimed.id
        RETURNING o.id, o.tenant_id, o.event_type, o.payload, o.status, o.attempts,
                  o.max_attempts, o.next_attempt_at, o.last_error, o.processed_at,
                  o.created_at, o.updated_at;
      `;

      const result = await client.query<OutboxEventRecord>(sql, [limit, OUTBOX_LEASE_SECONDS]);
      return result.rows;
    });
  }

  /**
   * Marks an outbox event as durably handed off to BullMQ.
   */
  async markProcessed(id: string): Promise<void> {
    await pool.query(
      `
      UPDATE outbox_events
      SET status = 'PROCESSED',
          processed_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1;
      `,
      [id],
    );
  }

  /**
   * Hands claimed-but-unstarted events back to PENDING (ready now, attempts unchanged),
   * so the next poll picks them up instead of waiting for the lease to expire.
   */
  async releaseClaims(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await pool.query(
      `
      UPDATE outbox_events
      SET status = 'PENDING', next_attempt_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
      WHERE id = ANY($1::uuid[]) AND status = 'PROCESSING';
      `,
      [ids],
    );
  }

  /**
   * A tenant's audit intents that precede the given outbox event (by created_at, id)
   * and are not yet processed, oldest first. Run on the audit transaction's client,
   * under the tenant chain lock (served by idx_outbox_pending_audit_intents).
   */
  async findPendingAuditIntentsBefore(
    client: PoolClient,
    tenantId: string,
    before: { createdAt: Date; id: string },
    limit = 100,
  ): Promise<PendingAuditIntent[]> {
    const result = await client.query<PendingAuditIntent>(
      `
      SELECT id, payload
      FROM outbox_events
      WHERE tenant_id = $1
        AND event_type = 'audit.record'
        AND status IN ('PENDING', 'PROCESSING')
        AND (created_at, id) < ($2::timestamptz, $3::uuid)
      ORDER BY created_at ASC, id ASC
      LIMIT $4;
      `,
      [tenantId, before.createdAt, before.id, limit],
    );
    return result.rows;
  }

  /**
   * Records a failed relay attempt with exponential backoff (capped at 256s),
   * or transitions to FAILED if max_attempts is exhausted.
   */
  async markFailedAttempt(id: string, errorMessage: string): Promise<OutboxStatus | null> {
    const result = await pool.query<{ status: OutboxStatus }>(
      `
      UPDATE outbox_events
      SET attempts = attempts + 1,
          status = CASE
            WHEN attempts + 1 >= max_attempts THEN 'FAILED'
            ELSE 'PENDING'
          END,
          next_attempt_at = CURRENT_TIMESTAMP + (POWER(2, LEAST(attempts + 1, 8)) * INTERVAL '1 second'),
          last_error = $2,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = $1
      RETURNING status;
      `,
      [id, errorMessage.slice(0, 1000)],
    );
    return result.rows[0]?.status ?? null;
  }

  /**
   * Prunes PROCESSED outbox events older than `retentionDays`, in bounded batches so a
   * large backlog never becomes one long, lock-heavy DELETE. The scheduled cleanup
   * lives in RetentionService (which also prunes FAILED events); this stays as a
   * small utility for scripts and tests.
   */
  async pruneProcessed(retentionDays = 7, batchSize = 5000): Promise<number> {
    let total = 0;
    for (;;) {
      const result = await pool.query(
        `
        DELETE FROM outbox_events WHERE id IN (
          SELECT id FROM outbox_events
          WHERE status = 'PROCESSED'
            AND processed_at < CURRENT_TIMESTAMP - ($1 * INTERVAL '1 day')
          LIMIT $2
        );
        `,
        [retentionDays, batchSize],
      );
      const deleted = result.rowCount ?? 0;
      total += deleted;
      if (deleted < batchSize) return total;
    }
  }
}

export const outboxRepository = new OutboxRepository();
