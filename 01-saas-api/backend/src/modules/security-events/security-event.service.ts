import crypto from "crypto";
import { type PoolClient } from "pg";
import { uuidv7 } from "uuidv7";
import { pool } from "../../config/database";
import { logger } from "../../config/logger";
import { getRequestContext } from "../../lib/context";
import {
  buildKeysetPage,
  resolveKeysetParams,
  type KeysetOptions,
  type PaginatedResult,
} from "../../lib/pagination";

/**
 * Account-level security events (no tenant). Workspace actions go to the per-tenant,
 * hash-chained audit log instead (AuditService).
 */
export type SecurityEventType =
  | "auth.signup"
  | "auth.login_succeeded"
  | "auth.login_failed"
  | "auth.mfa_failed"
  | "auth.refresh_token_reuse_detected"
  | "auth.password_changed"
  | "auth.password_reset_requested"
  | "auth.password_reset_completed"
  | "auth.email_verified"
  | "auth.email_change_requested"
  | "auth.email_changed"
  | "auth.sso_identity_linked"
  | "auth.mfa_enabled"
  | "auth.mfa_disabled"
  | "auth.backup_codes_regenerated"
  | "auth.session_revoked"
  | "auth.other_sessions_revoked"
  | "account.anonymized";

export interface RecordSecurityEventInput {
  userId: string | null;
  eventType: SecurityEventType;
  metadata?: Record<string, unknown>;
  /** Override request metadata (defaults to the current request's IP / user agent). */
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface SecurityEventResponse {
  id: string;
  eventType: string;
  ipAddress: string | null;
  userAgent: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

interface SecurityEventRow {
  id: string;
  event_type: string;
  ip_address: string | null;
  user_agent: string | null;
  metadata: Record<string, unknown>;
  created_at: Date;
  cursor_ts: string;
}

/** Days security events are kept (enforced via purge_security_events, migration 029). */
export const SECURITY_EVENT_RETENTION_DAYS = 365;

/** Lets investigators match failed sign-ins for unknown emails without storing the address. */
export function emailFingerprint(email: string): string {
  return crypto.createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

const INSERT_SQL = `
  INSERT INTO security_events (id, user_id, event_type, ip_address, user_agent, metadata)
  VALUES ($1, $2, $3, $4, $5, $6)`;

export class SecurityEventService {
  private params(input: RecordSecurityEventInput): unknown[] {
    const ctx = getRequestContext();
    const ip = input.ipAddress !== undefined ? input.ipAddress : (ctx?.ipAddress ?? null);
    const ua = input.userAgent !== undefined ? input.userAgent : (ctx?.userAgent ?? null);
    return [
      uuidv7(),
      input.userId,
      input.eventType,
      ip?.slice(0, 45) ?? null,
      ua?.slice(0, 512) ?? null,
      JSON.stringify(input.metadata ?? {}),
    ];
  }

  /**
   * Records an event inside the caller's transaction: it commits or rolls back with
   * the change it describes (password change, reset, MFA change, anonymisation).
   */
  async recordInTransaction(client: PoolClient, input: RecordSecurityEventInput): Promise<void> {
    await client.query(INSERT_SQL, this.params(input));
  }

  /**
   * Records an event that has no surrounding transaction (sign-in outcomes, token
   * reuse). Best-effort: a logging failure must never turn a sign-in into an error.
   */
  async record(input: RecordSecurityEventInput): Promise<void> {
    try {
      await pool.query(INSERT_SQL, this.params(input));
    } catch (err) {
      logger.error(
        { err: err instanceof Error ? err.message : String(err), eventType: input.eventType },
        "Failed to record security event",
      );
    }
  }

  /** A user's own account activity, newest first (keyset pagination). */
  async listForUser(
    userId: string,
    options: KeysetOptions = {},
  ): Promise<PaginatedResult<SecurityEventResponse>> {
    const { cursorPayload, limit, fetchLimit } = resolveKeysetParams(options);
    const values: unknown[] = [userId];
    let cursorSql = "";
    if (cursorPayload) {
      cursorSql = "AND (created_at, id) < ($2::timestamptz, $3::uuid)";
      values.push(cursorPayload.createdAt, cursorPayload.id);
    }
    values.push(fetchLimit);

    const result = await pool.query<SecurityEventRow>(
      `SELECT id, event_type, ip_address, user_agent, metadata, created_at,
              to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts
       FROM security_events
       WHERE user_id = $1 ${cursorSql}
       ORDER BY created_at DESC, id DESC
       LIMIT $${values.length}`,
      values,
    );

    return buildKeysetPage(result.rows, limit, (row) => ({
      id: row.id,
      eventType: row.event_type,
      ipAddress: row.ip_address,
      userAgent: row.user_agent,
      metadata: row.metadata,
      createdAt: new Date(row.created_at).toISOString(),
    }));
  }
}

export const securityEventService = new SecurityEventService();
