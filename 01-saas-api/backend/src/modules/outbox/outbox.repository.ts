import { type PoolClient } from "pg";
import { uuidv7 } from "uuidv7";
import { pool, withTransaction } from "../../config/database";

export type OutboxEventType =
  | "webhook.fanout"
  | "job.task_assigned"
  | "job.welcome_email"
  | "job.email_verification"
  | "job.password_reset";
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
   * Atomically claims a batch of ready PENDING events (or stale PROCESSING leases > 30s)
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
            OR (status = 'PROCESSING' AND updated_at < CURRENT_TIMESTAMP - INTERVAL '120 seconds')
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

      const result = await client.query<OutboxEventRecord>(sql, [limit]);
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
   * Records a failed relay attempt with exponential backoff (capped at 256s),
   * or transitions to FAILED if max_attempts is exhausted.
   */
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
   * Prunes PROCESSED outbox events older than `retentionDays` to prevent unbounded table bloat.
   */
  async pruneProcessed(retentionDays = 7): Promise<number> {
    const result = await pool.query(
      `
      DELETE FROM outbox_events
      WHERE status = 'PROCESSED'
        AND processed_at < CURRENT_TIMESTAMP - ($1 * INTERVAL '1 day');
      `,
      [retentionDays],
    );
    return result.rowCount ?? 0;
  }
}

export const outboxRepository = new OutboxRepository();
