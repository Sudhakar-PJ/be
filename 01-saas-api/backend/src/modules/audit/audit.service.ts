import crypto from "crypto";
import { AUDIT_CHAIN_STATEMENT_TIMEOUT_MS } from "./audit-timeouts";
import { type PoolClient } from "pg";
import { uuidv7 } from "uuidv7";
import { withTenantTransaction } from "../../config/database";
import { getRequestContext } from "../../lib/context";
import { logger } from "../../config/logger";
import { outboxRepository } from "../outbox/outbox.repository";
import { auditRepository } from "./audit.repository";
import { AuditLogRecord, AuditVerificationResult, CreateAuditLogInput } from "./audit.types";

export const GENESIS_HASH = "0".repeat(64);

/**
 * Deterministically serializes JSON payloads by recursively sorting object keys.
 * Ensures { a: 1, b: 2 } and { b: 2, a: 1 } yield the exact same SHA-256 digest.
 */
export function canonicalizeJson(obj: unknown): string {
  if (obj === null || typeof obj !== "object") {
    return JSON.stringify(obj);
  }
  if (Array.isArray(obj)) {
    return `[${obj.map(canonicalizeJson).join(",")}]`;
  }
  const keys = Object.keys(obj as Record<string, unknown>).sort();
  const pairs = keys.map(
    (k) => `${JSON.stringify(k)}:${canonicalizeJson((obj as Record<string, unknown>)[k])}`,
  );
  return `{${pairs.join(",")}}`;
}

/**
 * Computes a deterministic SHA-256 hash for an audit log entry.
 */
export function computeAuditHash(params: {
  previousHash: string;
  tenantId: string;
  actorId: string | null;
  actorType: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  payload: Record<string, unknown>;
  createdAt: Date | string;
}): string {
  const createdAtIso =
    params.createdAt instanceof Date
      ? params.createdAt.toISOString()
      : new Date(params.createdAt).toISOString();

  const content = [
    params.previousHash,
    params.tenantId,
    params.actorId ?? "",
    params.actorType,
    params.action,
    params.resourceType,
    params.resourceId ?? "",
    canonicalizeJson(params.payload),
    createdAtIso,
  ].join("|");

  return crypto.createHash("sha256").update(content).digest("hex");
}

/**
 * Retry budget for audit.record outbox intents. With backoff capped at 256s, 50
 * attempts span roughly 3 hours, so an ordinary database incident does not exhaust
 * them. Intents that still end up FAILED are never purged by retention: they are the
 * only record of an entry missing from the chain and must be replayed (see the
 * AuditIntentsFailed alert).
 */
export const AUDIT_INTENT_MAX_ATTEMPTS = 50;

/** Upper bound of earlier intents chained ahead of one relayed intent (keeps the lock hold short). */
const MAX_EARLIER_INTENTS_PER_APPEND = 100;

export interface RecordEventOptions {
  /**
   * The outbox event this entry is relayed from. When given, the tenant's earlier
   * not-yet-chained audit intents are appended first, so the chain follows outbox
   * order even when several relays race for the tenant lock.
   */
  outboxEvent?: { id: string; createdAt: Date };
}

function parseOccurredAt(value: string | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export class AuditService {
  /**
   * Records an audit entry as part of the caller's business transaction.
   *
   * Writes an `audit.record` intent to the outbox (same transaction, so the entry
   * can't be lost if the process dies after commit). The outbox relay then appends it
   * to the hash chain via recordEvent. Request handlers no longer each hold a pooled
   * connection while queueing on the tenant's chain lock: the relay processes
   * intents one at a time, so chain writes use at most one connection per relay.
   * The caller should kick the outbox relay after COMMIT, as for any outbox event.
   *
   * The action's time is captured here (occurredAt), not when the relay chains it.
   */
  async recordInTransaction(client: PoolClient, input: CreateAuditLogInput): Promise<void> {
    const { id: _ignored, ...intent } = input;
    // Whether the actor authenticated with a PAT rather than a user session.
    // Client IP / user agent are deliberately NOT recorded: audit_logs is immutable, so
    // GDPR erasure could never remove them. They live in security_events, which
    // anonymisation scrubs.
    const ctx = getRequestContext();
    await outboxRepository.insert(
      {
        tenantId: input.tenantId,
        eventType: "audit.record",
        payload: {
          ...intent,
          actorType: intent.actorType ?? (ctx?.authType === "PAT" ? "pat" : "user"),
          ipAddress: null,
          userAgent: null,
          occurredAt: intent.occurredAt ?? new Date().toISOString(),
        },
        maxAttempts: AUDIT_INTENT_MAX_ATTEMPTS,
      },
      client,
    );
  }

  /**
   * Appends an immutable, hash-chained audit log entry.
   * Uses an advisory transaction lock scoped to the tenant to guarantee
   * serial execution and eliminate race conditions during chain calculation.
   * Idempotent when `input.id` is given: an entry already written with that id is
   * returned as-is (the outbox relay retries with the same id).
   */
  async recordEvent(
    input: CreateAuditLogInput,
    options: RecordEventOptions = {},
  ): Promise<AuditLogRecord> {
    return withTenantTransaction(input.tenantId, async (client) => {
      // Waiting for the chain lock can legitimately exceed the pool's 10s default.
      await client.query("SELECT set_config('statement_timeout', $1, true)", [
        String(AUDIT_CHAIN_STATEMENT_TIMEOUT_MS),
      ]);

      // 1. Acquire transaction-scoped advisory lock for this tenant.
      // Serializes concurrent audit writes within this tenant while allowing other tenants to run concurrently.
      await client.query("SELECT pg_advisory_xact_lock(hashtext('audit_logs:' || $1::text))", [
        input.tenantId,
      ]);

      if (input.id) {
        const existing = await auditRepository.findById(client, input.tenantId, input.id);
        if (existing) return existing;
      }

      if (options.outboxEvent) {
        await this.appendEarlierIntents(client, input.tenantId, options.outboxEvent);
      }

      return this.appendEntry(client, input);
    });
  }

  /**
   * Chains a tenant's earlier pending intents (outbox order) ahead of the current one.
   * Each is idempotent by id, so its own relay later finds it already chained. Each
   * runs in a savepoint: one that fails (e.g. a bad payload) is skipped and left to
   * its own retry, instead of blocking every later audit entry of the tenant.
   * Caller must hold the tenant chain lock.
   */
  private async appendEarlierIntents(
    client: PoolClient,
    tenantId: string,
    before: { id: string; createdAt: Date },
  ): Promise<void> {
    const earlier = await outboxRepository.findPendingAuditIntentsBefore(
      client,
      tenantId,
      before,
      MAX_EARLIER_INTENTS_PER_APPEND,
    );

    for (const intent of earlier) {
      const payload = intent.payload as unknown as CreateAuditLogInput;
      if (payload.tenantId !== tenantId) continue;
      if (await auditRepository.findById(client, tenantId, intent.id)) continue;

      await client.query("SAVEPOINT audit_earlier_intent");
      try {
        await this.appendEntry(client, { ...payload, id: intent.id });
        await client.query("RELEASE SAVEPOINT audit_earlier_intent");
      } catch (err) {
        await client.query("ROLLBACK TO SAVEPOINT audit_earlier_intent");
        logger.warn(
          { err: err instanceof Error ? err.message : String(err), outboxEventId: intent.id },
          "Could not chain earlier audit intent ahead of a later one; leaving it to its own retry",
        );
      }
    }
  }

  /** Computes and inserts the next chain entry. Caller must hold the tenant chain lock. */
  private async appendEntry(
    client: PoolClient,
    input: CreateAuditLogInput,
  ): Promise<AuditLogRecord> {
    // Fetch the chain tip (highest seq) to obtain previous_hash and the next seq.
    const latest = await auditRepository.getLatestForTenant(client, input.tenantId);
    const previousHash = latest ? latest.current_hash : GENESIS_HASH;
    const seq = latest ? Number(latest.seq) + 1 : 1;

    // created_at is the time of the action (occurredAt), never earlier than the tip's,
    // so created_at order always agrees with chain (seq) order. That keeps listings
    // consistent, and keeps pre-026 replicas (which find the tip by created_at) on the
    // real tip during a rolling deploy.
    let createdAt = parseOccurredAt(input.occurredAt) ?? new Date();
    if (latest && createdAt.getTime() < new Date(latest.created_at).getTime()) {
      createdAt = new Date(latest.created_at);
    }

    const id = input.id ?? uuidv7();
    const actorId = input.actorId ?? null;
    const actorType = input.actorType ?? "user";
    const resourceId = input.resourceId ?? null;
    const payload = input.payload ?? {};

    const currentHash = computeAuditHash({
      previousHash,
      tenantId: input.tenantId,
      actorId,
      actorType,
      action: input.action,
      resourceType: input.resourceType,
      resourceId,
      payload,
      createdAt,
    });

    const record = await auditRepository.insert(client, {
      id,
      tenantId: input.tenantId,
      seq,
      actorId,
      actorType,
      action: input.action,
      resourceType: input.resourceType,
      resourceId,
      payload,
      // Never persisted: see recordInTransaction (immutable rows can't be GDPR-scrubbed).
      ipAddress: null,
      userAgent: null,
      previousHash,
      currentHash,
      createdAt,
    });

    logger.info(
      {
        auditId: record.id,
        tenantId: record.tenant_id,
        action: record.action,
        currentHash: record.current_hash,
      },
      "Audit log entry recorded",
    );

    return record;
  }

  /**
   * Cryptographically verifies the integrity of an entire tenant's audit trail.
   * Walks the chain from Genesis to tip, verifying:
   * 1. previous_hash link integrity between consecutive rows
   * 2. current_hash mathematical validity against record contents
   */
  async verifyChain(tenantId: string): Promise<AuditVerificationResult> {
    return withTenantTransaction(tenantId, async (client) => {
      const records = await auditRepository.getAllForTenantAsc(client, tenantId);

      if (records.length === 0) {
        return {
          isValid: true,
          totalEntries: 0,
        };
      }

      for (let i = 0; i < records.length; i++) {
        const record = records[i]!;

        // 1. Verify previous_hash linkage
        if (i === 0) {
          if (record.previous_hash !== GENESIS_HASH) {
            return {
              isValid: false,
              totalEntries: records.length,
              tamperedIndex: 0,
              tamperedLogId: record.id,
              reason: "Genesis record has invalid previous_hash",
              expectedHash: GENESIS_HASH,
              actualHash: record.previous_hash,
            };
          }
        } else {
          const previousRecord = records[i - 1]!;
          if (record.previous_hash !== previousRecord.current_hash) {
            return {
              isValid: false,
              totalEntries: records.length,
              tamperedIndex: i,
              tamperedLogId: record.id,
              reason:
                "Hash chain broken: previous_hash does not match preceding record current_hash",
              expectedHash: previousRecord.current_hash,
              actualHash: record.previous_hash,
            };
          }
        }

        // 2. Re-compute and verify current_hash
        const expectedCurrentHash = computeAuditHash({
          previousHash: record.previous_hash,
          tenantId: record.tenant_id,
          actorId: record.actor_id,
          actorType: record.actor_type,
          action: record.action,
          resourceType: record.resource_type,
          resourceId: record.resource_id,
          payload: record.payload,
          createdAt: record.created_at,
        });

        if (record.current_hash !== expectedCurrentHash) {
          return {
            isValid: false,
            totalEntries: records.length,
            tamperedIndex: i,
            tamperedLogId: record.id,
            reason: "Record content was tampered: stored current_hash does not match computed hash",
            expectedHash: expectedCurrentHash,
            actualHash: record.current_hash,
          };
        }
      }

      return {
        isValid: true,
        totalEntries: records.length,
      };
    });
  }
}

export const auditService = new AuditService();
