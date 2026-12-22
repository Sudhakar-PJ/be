import { z } from "zod";
import { withTenantTransaction } from "../../config/database";
import { BadRequestError, ValidationError } from "../../lib/apiError";

/**
 * One action or several: `action=task.,project.deleted`. Each is
 * exact (`task.created`) or a prefix ending in a dot (`task.`); an entry matching any is listed.
 */
const actionList = z
  .union([z.string(), z.array(z.string())])
  .transform((raw) =>
    (Array.isArray(raw) ? raw : [raw])
      .flatMap((part) => part.split(","))
      .map((part) => part.trim())
      .filter((part) => part.length > 0),
  )
  .pipe(
    z
      .array(
        z
          .string()
          .max(100)
          .regex(/^[a-z0-9_.]+$/, "Letters, digits, underscores and dots only"),
      )
      .min(1)
      .max(20, "At most 20 actions"),
  )
  .transform((list) => [...new Set(list)]);

/** A moment (`2026-12-01T09:30:00+05:30`) or a day (`2026-12-01`, read as midnight UTC). */
const instant = z.union([
  z.string().datetime({ offset: true }),
  z
    .string()
    .date()
    .transform((day) => `${day}T00:00:00Z`),
]);

/**
 * GET /tenants/:id/audit-logs: the workspace's audit trail for its admins and owners,
 * newest first. Leaves out the hash-chain internals (previous/current hash) and the user
 * agent; names the actor so the list reads without a member lookup.
 */
export const listAuditLogsSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid workspace ID"),
  }),
  query: z.object({
    cursor: z.string().max(500).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    action: actionList.optional(),
    actorId: z.string().uuid("Invalid actor ID").optional(),
    resourceType: z.string().trim().max(50).optional(),
    resourceId: z.string().trim().max(255).optional(),
    /** Entries at or after this moment. */
    from: instant.optional(),
    /** Entries before this moment (exclusive). */
    to: instant.optional(),
  }),
});

export type ListAuditLogsQuery = z.infer<typeof listAuditLogsSchema>["query"];

export interface AuditLogEntryResponse {
  id: string;
  seq: number;
  action: string;
  actorType: string;
  actor: { id: string; fullName: string; email: string } | null;
  resourceType: string;
  resourceId: string | null;
  payload: Record<string, unknown>;
  ipAddress: string | null;
  createdAt: string;
}

interface AuditCursor {
  createdAt: string;
  id: string;
}

function decodeAuditCursor(raw: string): AuditCursor {
  try {
    const parsed = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8"),
    ) as Partial<AuditCursor>;
    if (
      typeof parsed.createdAt === "string" &&
      !Number.isNaN(Date.parse(parsed.createdAt)) &&
      typeof parsed.id === "string" &&
      /^[0-9a-f-]{36}$/i.test(parsed.id)
    ) {
      return { createdAt: parsed.createdAt, id: parsed.id };
    }
  } catch {
    // fall through
  }
  throw new BadRequestError("Invalid or corrupted pagination cursor", "INVALID_PAGINATION_CURSOR");
}

export async function listAuditLogs(tenantId: string, query: ListAuditLogsQuery) {
  if (query.from && query.to && Date.parse(query.from) >= Date.parse(query.to)) {
    throw new ValidationError("The request payload failed schema validation", [
      { field: "query.to", message: "to must be after from" },
    ]);
  }
  const cursor = query.cursor ? decodeAuditCursor(query.cursor) : undefined;
  const conditions = ["a.tenant_id = $1"];
  const values: unknown[] = [tenantId];
  let i = 2;

  if (query.action) {
    const exact = query.action.filter((a) => !a.endsWith("."));
    // `_` is a LIKE wildcard: escape it (backslash, LIKE's default escape) so `custom_field.`
    // matches only itself.
    const prefixes = query.action
      .filter((a) => a.endsWith("."))
      .map((a) => `${a.replace(/_/g, "\\_")}%`);
    const anyOf: string[] = [];
    if (exact.length > 0) {
      anyOf.push(`a.action = ANY($${i++}::text[])`);
      values.push(exact);
    }
    if (prefixes.length > 0) {
      anyOf.push(`a.action LIKE ANY($${i++}::text[])`);
      values.push(prefixes);
    }
    conditions.push(`(${anyOf.join(" OR ")})`);
  }
  if (query.from) {
    conditions.push(`a.created_at >= $${i++}::timestamptz`);
    values.push(query.from);
  }
  if (query.to) {
    conditions.push(`a.created_at < $${i++}::timestamptz`);
    values.push(query.to);
  }
  if (query.actorId) {
    conditions.push(`a.actor_id = $${i++}`);
    values.push(query.actorId);
  }
  if (query.resourceType) {
    conditions.push(`a.resource_type = $${i++}`);
    values.push(query.resourceType);
  }
  if (query.resourceId) {
    conditions.push(`a.resource_id = $${i++}`);
    values.push(query.resourceId);
  }
  if (cursor) {
    conditions.push(`(a.created_at, a.id) < ($${i++}::timestamptz, $${i++}::uuid)`);
    values.push(cursor.createdAt, cursor.id);
  }
  values.push(query.limit + 1);

  const result = await withTenantTransaction(tenantId, (client) =>
    client.query<{
      id: string;
      seq: string;
      action: string;
      actor_type: string;
      actor_id: string | null;
      actor_name: string | null;
      actor_email: string | null;
      resource_type: string;
      resource_id: string | null;
      payload: Record<string, unknown>;
      ip_address: string | null;
      created_at: Date;
      cursor_ts: string;
    }>(
      `SELECT a.id, a.seq, a.action, a.actor_type, a.actor_id,
              u.full_name AS actor_name, u.email AS actor_email,
              a.resource_type, a.resource_id, a.payload, a.ip_address, a.created_at,
              to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts
       FROM audit_logs a
       LEFT JOIN users u ON u.id = a.actor_id
       WHERE ${conditions.join(" AND ")}
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT $${i};`,
      values,
    ),
  );

  const rows = result.rows.slice(0, query.limit);
  const hasNextPage = result.rows.length > query.limit;
  const last = rows[rows.length - 1];
  const items: AuditLogEntryResponse[] = rows.map((r) => ({
    id: r.id,
    seq: Number(r.seq),
    action: r.action,
    actorType: r.actor_type,
    actor:
      r.actor_id && r.actor_name !== null && r.actor_email !== null
        ? { id: r.actor_id, fullName: r.actor_name, email: r.actor_email }
        : null,
    resourceType: r.resource_type,
    resourceId: r.resource_id,
    payload: r.payload,
    ipAddress: r.ip_address,
    createdAt: r.created_at.toISOString(),
  }));
  return {
    items,
    pageInfo: {
      hasNextPage,
      endCursor:
        hasNextPage && last
          ? Buffer.from(
              JSON.stringify({ createdAt: last.cursor_ts, id: last.id }),
              "utf8",
            ).toString("base64url")
          : null,
    },
  };
}
