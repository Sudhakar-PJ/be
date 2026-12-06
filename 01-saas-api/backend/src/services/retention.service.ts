import crypto from "crypto";
import { type PoolClient } from "pg";
import { pool, withTenantTransaction } from "../config/database";
import { logger } from "../config/logger";
import { redis } from "../config/redis";
import { retentionRowsDeletedTotal } from "../metrics/database.metrics";
import { SECURITY_EVENT_RETENTION_DAYS } from "../modules/security-events/security-event.service";

/**
 * How long each kind of operational data is kept (days).
 *
 * Not covered on purpose:
 *  - audit_logs: append-only and hash-chained (immutability trigger). Old entries
 *    can only be removed by dropping whole time partitions, which needs the table
 *    partitioned first.
 *  - task_activities: product data (the task timeline users see), not logs.
 *  - FAILED audit.record outbox intents: each is the only copy of an audit entry that
 *    never reached the hash chain. They stay until replayed (AuditIntentsFailed alert).
 */
export interface RetentionPolicy {
  /** Sessions past their absolute expiry. Revoked-but-unexpired rows are kept: refresh-token reuse detection needs them. */
  expiredSessionsGraceDays: number;
  /** Verification / reset tokens past expiry (used or not). */
  authTokensDays: number;
  outboxProcessedDays: number;
  outboxFailedDays: number;
  webhookDeliveriesDays: number;
  /** Invitations this long past their expiry, whatever their status. */
  invitationsDays: number;
  /** Account security events (append-only; purged via the purge_security_events function). */
  securityEventsDays: number;
  /** Failed sign-ins on unknown emails: no user, attacker-controlled volume, so kept briefly. */
  unknownEmailLoginFailuresDays: number;
}

export const DEFAULT_RETENTION_POLICY: RetentionPolicy = {
  expiredSessionsGraceDays: 1,
  authTokensDays: 7,
  outboxProcessedDays: 7,
  outboxFailedDays: 30,
  webhookDeliveriesDays: 30,
  invitationsDays: 30,
  securityEventsDays: SECURITY_EVENT_RETENTION_DAYS,
  unknownEmailLoginFailuresDays: 30,
};

const BATCH_SIZE = 5000;
/** Upper bound per table per run, so one run can't monopolise the database. */
const MAX_BATCHES_PER_TABLE = 200;
const LOCK_KEY = "lock:retention";
const LOCK_TTL_SECONDS = 10 * 60;
/** The lock is renewed this often while a run is in progress, so a long run keeps it. */
const LOCK_RENEW_INTERVAL_MS = (LOCK_TTL_SECONDS * 1000) / 3;

// Releases the lock only if we still own it (the TTL may have expired and another
// replica taken over).
const RELEASE_LOCK_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0
`;

// Extends the TTL only if we still own the lock.
const RENEW_LOCK_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('EXPIRE', KEYS[1], ARGV[2]) end
return 0
`;

/** Thrown inside a run once the lock has been lost, to stop before another replica overlaps. */
class RetentionLockLostError extends Error {
  constructor() {
    super("Retention lock lost; stopping this run");
  }
}

type Runner = (sql: string, params: unknown[]) => Promise<number>;

/**
 * Runs a "DELETE ... WHERE id IN (SELECT ... LIMIT $n)" repeatedly until a batch
 * comes back short. Each batch is its own short statement (and transaction), so
 * locks and WAL stay small and normal traffic is not blocked.
 */
async function deleteInBatches(run: Runner, sql: string, params: unknown[]): Promise<number> {
  let total = 0;
  for (let i = 0; i < MAX_BATCHES_PER_TABLE; i++) {
    const deleted = await run(sql, [...params, BATCH_SIZE]);
    total += deleted;
    if (deleted < BATCH_SIZE) break;
  }
  return total;
}

const poolRunner: Runner = async (sql, params) => (await pool.query(sql, params)).rowCount ?? 0;

export class RetentionService {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;

  constructor(private readonly policy: RetentionPolicy = DEFAULT_RETENTION_POLICY) {}

  /** One full pass over every table. Skips (returns false) if another replica holds the lock. */
  async runOnce(): Promise<boolean> {
    const token = crypto.randomUUID();
    const acquired = await redis.set(LOCK_KEY, token, "EX", LOCK_TTL_SECONDS, "NX");
    if (!acquired) {
      logger.debug("Retention run skipped: another replica holds the lock");
      return false;
    }

    // Keep the lock while the run lasts. If a renewal finds the lock gone (Redis restart,
    // stalled process), stop at the next batch rather than overlap another replica.
    let lockLost = false;
    const renew = setInterval(() => {
      redis
        .eval(RENEW_LOCK_LUA, 1, LOCK_KEY, token, String(LOCK_TTL_SECONDS))
        .then((ok) => {
          if (ok !== 1) lockLost = true;
        })
        .catch((err: unknown) => {
          logger.warn(
            { err: err instanceof Error ? err.message : String(err) },
            "Retention lock renewal failed",
          );
        });
    }, LOCK_RENEW_INTERVAL_MS);
    renew.unref();
    this.assertLockHeld = () => {
      if (lockLost) throw new RetentionLockLostError();
    };

    try {
      await this.purgeGlobalTables();
      await this.purgeTenantScopedTables();
      return true;
    } catch (err) {
      if (err instanceof RetentionLockLostError) {
        logger.warn(err.message);
        return false;
      }
      throw err;
    } finally {
      clearInterval(renew);
      this.assertLockHeld = () => undefined;
      await redis.eval(RELEASE_LOCK_LUA, 1, LOCK_KEY, token).catch(() => undefined);
    }
  }

  /** Throws RetentionLockLostError once the run's lock has been lost. */
  private assertLockHeld: () => void = () => undefined;

  /** Wraps a runner so every batch first checks the lock is still ours. */
  private guarded(run: Runner): Runner {
    return (sql, params) => {
      this.assertLockHeld();
      return run(sql, params);
    };
  }

  private record(table: string, count: number): void {
    if (count > 0) {
      retentionRowsDeletedTotal.inc({ table }, count);
      logger.info({ table, deleted: count }, "Retention purged expired rows");
    }
  }

  /** Tables without RLS: plain batched deletes. */
  private async purgeGlobalTables(): Promise<void> {
    const p = this.policy;

    this.record(
      "sessions",
      await deleteInBatches(
        this.guarded(poolRunner),
        `DELETE FROM sessions WHERE id IN (
           SELECT id FROM sessions
           WHERE expires_at < CURRENT_TIMESTAMP - ($1 * INTERVAL '1 day')
           LIMIT $2)`,
        [p.expiredSessionsGraceDays],
      ),
    );

    this.record(
      "auth_tokens",
      await deleteInBatches(
        this.guarded(poolRunner),
        `DELETE FROM auth_tokens WHERE id IN (
           SELECT id FROM auth_tokens
           WHERE expires_at < CURRENT_TIMESTAMP - ($1 * INTERVAL '1 day')
           LIMIT $2)`,
        [p.authTokensDays],
      ),
    );

    this.record(
      "outbox_events.processed",
      await deleteInBatches(
        this.guarded(poolRunner),
        `DELETE FROM outbox_events WHERE id IN (
           SELECT id FROM outbox_events
           WHERE status = 'PROCESSED'
             AND processed_at < CURRENT_TIMESTAMP - ($1 * INTERVAL '1 day')
           LIMIT $2)`,
        [p.outboxProcessedDays],
      ),
    );

    this.record(
      "outbox_events.failed",
      await deleteInBatches(
        this.guarded(poolRunner),
        `DELETE FROM outbox_events WHERE id IN (
           SELECT id FROM outbox_events
           WHERE status = 'FAILED'
             AND event_type <> 'audit.record'
             AND updated_at < CURRENT_TIMESTAMP - ($1 * INTERVAL '1 day')
           LIMIT $2)`,
        [p.outboxFailedDays],
      ),
    );

    // security_events is append-only for the runtime role; the sanctioned purge goes
    // through a SECURITY DEFINER function (migration 029).
    this.record(
      "security_events",
      await deleteInBatches(
        this.guarded(
          async (sql, params) => (await pool.query<{ n: number }>(sql, params)).rows?.[0]?.n ?? 0,
        ),
        `SELECT purge_security_events($1, $2) AS n`,
        [p.securityEventsDays],
      ),
    );

    // Unknown-email failed sign-ins get a much shorter retention (migration 030).
    this.record(
      "security_events.unknown_email",
      await deleteInBatches(
        this.guarded(
          async (sql, params) => (await pool.query<{ n: number }>(sql, params)).rows?.[0]?.n ?? 0,
        ),
        `SELECT purge_unknown_email_login_failures($1, $2) AS n`,
        [p.unknownEmailLoginFailuresDays],
      ),
    );
  }

  /**
   * FORCE-RLS tables: a delete without a tenant context matches zero rows, so visit
   * each tenant with its context set (one short transaction per batch).
   */
  private async purgeTenantScopedTables(): Promise<void> {
    const p = this.policy;
    const tenants = await pool.query<{ id: string }>(`SELECT id FROM tenants`);
    let deliveries = 0;
    let invitations = 0;

    for (const { id: tenantId } of tenants.rows) {
      const tenantRunner: Runner = this.guarded((sql, params) =>
        withTenantTransaction(
          tenantId,
          async (client: PoolClient) => (await client.query(sql, params)).rowCount ?? 0,
        ),
      );

      deliveries += await deleteInBatches(
        tenantRunner,
        `DELETE FROM webhook_deliveries WHERE tenant_id = $1 AND id IN (
           SELECT id FROM webhook_deliveries
           WHERE tenant_id = $1 AND delivered_at < CURRENT_TIMESTAMP - ($2 * INTERVAL '1 day')
           LIMIT $3)`,
        [tenantId, p.webhookDeliveriesDays],
      );

      invitations += await deleteInBatches(
        tenantRunner,
        `DELETE FROM tenant_invitations WHERE tenant_id = $1 AND id IN (
           SELECT id FROM tenant_invitations
           WHERE tenant_id = $1 AND expires_at < CURRENT_TIMESTAMP - ($2 * INTERVAL '1 day')
           LIMIT $3)`,
        [tenantId, p.invitationsDays],
      );
    }

    this.record("webhook_deliveries", deliveries);
    this.record("tenant_invitations", invitations);
  }

  /** Runs periodically in the worker process (first run after `initialDelayMs`). */
  start(intervalMs = 60 * 60 * 1000, initialDelayMs = 60 * 1000): void {
    if (this.timer) return;
    const tick = (): void => {
      if (this.running) return;
      this.running = this.runOnce()
        .then(() => undefined)
        .catch((err: unknown) => {
          logger.error(
            { err: err instanceof Error ? err.message : String(err) },
            "Retention run failed",
          );
        })
        .finally(() => {
          this.running = null;
        });
    };
    const first = setTimeout(() => {
      tick();
      this.timer = setInterval(tick, intervalMs);
      this.timer.unref();
    }, initialDelayMs);
    first.unref();
    this.timer = first;
    logger.info({ intervalMs }, "Retention job scheduled");
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.running) await this.running;
  }
}

export const retentionService = new RetentionService();
