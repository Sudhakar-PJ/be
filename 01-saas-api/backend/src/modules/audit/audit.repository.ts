import { PoolClient } from "pg";
import {
  buildKeysetPage,
  resolveKeysetParams,
  type KeysetOptions,
  type PaginatedResult,
} from "../../lib/pagination";
import { AuditLogRecord } from "./audit.types";

export class AuditRepository {
  /**
   * Fetches the chain tip for a tenant (highest seq) to retrieve its current_hash.
   * Ordered by seq, never by created_at: timestamps come from app-server clocks that
   * can disagree across replicas (see migration 026).
   */
  async getLatestForTenant(client: PoolClient, tenantId: string): Promise<AuditLogRecord | null> {
    const result = await client.query<AuditLogRecord>(
      `SELECT
        id, tenant_id, seq, actor_id, actor_type, action,
        resource_type, resource_id, payload, ip_address,
        user_agent, previous_hash, current_hash, created_at
      FROM audit_logs
      WHERE tenant_id = $1
      ORDER BY seq DESC
      LIMIT 1`,
      [tenantId],
    );
    return result.rows[0] ?? null;
  }

  /** Looks up one entry by id (used to make retried audit intents idempotent). */
  async findById(client: PoolClient, tenantId: string, id: string): Promise<AuditLogRecord | null> {
    const result = await client.query<AuditLogRecord>(
      `SELECT
        id, tenant_id, seq, actor_id, actor_type, action,
        resource_type, resource_id, payload, ip_address,
        user_agent, previous_hash, current_hash, created_at
      FROM audit_logs
      WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id],
    );
    return result.rows[0] ?? null;
  }

  /**
   * Inserts an immutable audit log record.
   */
  async insert(
    client: PoolClient,
    record: {
      id: string;
      tenantId: string;
      seq: number;
      actorId: string | null;
      actorType: string;
      action: string;
      resourceType: string;
      resourceId: string | null;
      payload: Record<string, unknown>;
      ipAddress: string | null;
      userAgent: string | null;
      previousHash: string;
      currentHash: string;
      createdAt: Date;
    },
  ): Promise<AuditLogRecord> {
    const result = await client.query<AuditLogRecord>(
      `INSERT INTO audit_logs (
        id, tenant_id, seq, actor_id, actor_type, action,
        resource_type, resource_id, payload, ip_address,
        user_agent, previous_hash, current_hash, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
      RETURNING
        id, tenant_id, seq, actor_id, actor_type, action,
        resource_type, resource_id, payload, ip_address,
        user_agent, previous_hash, current_hash, created_at`,
      [
        record.id,
        record.tenantId,
        record.seq,
        record.actorId,
        record.actorType,
        record.action,
        record.resourceType,
        record.resourceId,
        JSON.stringify(record.payload),
        record.ipAddress,
        record.userAgent,
        record.previousHash,
        record.currentHash,
        record.createdAt,
      ],
    );
    const inserted = result.rows[0];
    if (!inserted) {
      throw new Error("Failed to insert audit log entry");
    }
    return inserted;
  }

  /**
   * Reads all audit log entries for a tenant in chain order (ascending seq) for
   * cryptographic chain verification.
   */
  async getAllForTenantAsc(client: PoolClient, tenantId: string): Promise<AuditLogRecord[]> {
    const result = await client.query<AuditLogRecord>(
      `SELECT
        id, tenant_id, seq, actor_id, actor_type, action,
        resource_type, resource_id, payload, ip_address,
        user_agent, previous_hash, current_hash, created_at
      FROM audit_logs
      WHERE tenant_id = $1
      ORDER BY seq ASC`,
      [tenantId],
    );
    return result.rows;
  }

  /**
   * Keyset-paginated list of audit logs for a tenant (newest first, zero OFFSET).
   */
  async listForTenant(
    client: PoolClient,
    tenantId: string,
    options: KeysetOptions = {},
  ): Promise<PaginatedResult<AuditLogRecord>> {
    interface AuditKeysetRow extends AuditLogRecord {
      cursor_ts: string;
    }

    const { cursorPayload, limit, fetchLimit } = resolveKeysetParams(options);
    const conditions: string[] = ["tenant_id = $1"];
    const values: unknown[] = [tenantId];
    let paramIndex = 2;

    if (cursorPayload) {
      conditions.push(`(created_at, id) < ($${paramIndex++}::timestamptz, $${paramIndex++}::uuid)`);
      values.push(cursorPayload.createdAt, cursorPayload.id);
    }

    values.push(fetchLimit);

    const result = await client.query<AuditKeysetRow>(
      `SELECT
        id, tenant_id, seq, actor_id, actor_type, action,
        resource_type, resource_id, payload, ip_address,
        user_agent, previous_hash, current_hash, created_at,
        to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts
      FROM audit_logs
      WHERE ${conditions.join(" AND ")}
      ORDER BY created_at DESC, id DESC
      LIMIT $${paramIndex}`,
      values,
    );

    return buildKeysetPage(result.rows, limit, (row) => row);
  }
}
export const auditRepository = new AuditRepository();
