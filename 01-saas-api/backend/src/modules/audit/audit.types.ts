export type AuditActorType = "user" | "pat" | "system";

export interface AuditLogRecord {
  id: string;
  tenant_id: string;
  /** Position in the tenant's hash chain (1-based). pg returns BIGINT as a string. */
  seq: string;
  actor_id: string | null;
  actor_type: AuditActorType;
  action: string;
  resource_type: string;
  resource_id: string | null;
  payload: Record<string, unknown>;
  ip_address: string | null;
  user_agent: string | null;
  previous_hash: string;
  current_hash: string;
  created_at: Date;
}

export interface CreateAuditLogInput {
  /**
   * Optional fixed id. Audit intents relayed from the outbox pass the outbox event id,
   * so a retried delivery finds the entry already written instead of duplicating it.
   */
  id?: string;
  tenantId: string;
  actorId?: string | null;
  actorType?: AuditActorType;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  payload?: Record<string, unknown>;
  ipAddress?: string | null;
  userAgent?: string | null;
  /**
   * When the audited action happened (ISO-8601). Captured by recordInTransaction at
   * the business write, so the entry keeps the action's time even when the outbox
   * relay chains it later. Defaults to the time of chaining when absent.
   */
  occurredAt?: string;
}

export interface AuditVerificationResult {
  isValid: boolean;
  totalEntries: number;
  tamperedIndex?: number;
  tamperedLogId?: string;
  reason?: string;
  expectedHash?: string;
  actualHash?: string;
}
