import { z } from "zod";

/** GET /tenants/{id}/audit-logs: `{ items, pageInfo }`, newest first. */
const auditLogEntrySchema = z.object({
  id: z.string(),
  seq: z.number(),
  action: z.string(),
  actorType: z.string(),
  actor: z.object({ id: z.string(), fullName: z.string(), email: z.string() }).nullable(),
  resourceType: z.string(),
  resourceId: z.string().nullable(),
  payload: z.record(z.string(), z.unknown()),
  ipAddress: z.string().nullable(),
  createdAt: z.string(),
});
export type AuditLogEntry = z.infer<typeof auditLogEntrySchema>;

export const auditLogPageResponse = z.object({
  status: z.literal("success"),
  data: z.object({
    items: z.array(auditLogEntrySchema),
    pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
  }),
});

/**
 * The kinds of event the list can be narrowed to: the API takes an exact action or a prefix
 * ending in a dot.
 */
export const AUDIT_KINDS = [
  { value: "task.", label: "Tasks" },
  { value: "project.", label: "Projects" },
  { value: "member.", label: "Members" },
  { value: "invitation.", label: "Invitations" },
  { value: "custom_field.", label: "Custom fields" },
  { value: "pat.", label: "Access tokens" },
  { value: "webhook.", label: "Webhooks" },
  { value: "workspace.", label: "Workspace" },
] as const;
export type AuditKind = (typeof AUDIT_KINDS)[number]["value"];

/** Optional keys, so links to the page need no search; the validator still sets them all. */
export interface AuditFilters {
  /** Kinds of change, comma-separated in `AUDIT_KINDS` order (`task.,project.`). Read with `kindsOf`. */
  action?: string | undefined;
  actor?: string | undefined;
  /** First day shown, `YYYY-MM-DD` in the viewer's time zone. */
  from?: string | undefined;
  /** Last day shown (included), `YYYY-MM-DD` in the viewer's time zone. */
  to?: string | undefined;
}

/** The kinds a filter holds: known ones only, in `AUDIT_KINDS` order, no repeats. */
export function kindsOf(action: unknown): AuditKind[] {
  const chosen = new Set(typeof action === "string" ? action.split(",") : []);
  return AUDIT_KINDS.filter((kind) => chosen.has(kind.value)).map((kind) => kind.value);
}

/** The URL value for some kinds; undefined for none. */
export function joinKinds(kinds: readonly AuditKind[]): string | undefined {
  const list = kindsOf(kinds.join(","));
  return list.length > 0 ? list.join(",") : undefined;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A calendar day as a local Date at midnight, or undefined if `value` isn't a real day. */
function localDay(value: unknown, offsetDays = 0): Date | undefined {
  const match = typeof value === "string" ? DAY.exec(value) : null;
  if (!match) return undefined;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(y, m - 1, d);
  // Rejects 2026-02-31, which Date would roll over into March.
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) {
    return undefined;
  }
  date.setDate(date.getDate() + offsetDays);
  return date;
}

/** The route's search params: every key, undefined when missing or not one we know. */
export function validateAuditSearch(search: Record<string, unknown>): AuditFilters {
  const action = joinKinds(kindsOf(search.action));
  const actor =
    typeof search.actor === "string" && UUID.test(search.actor) ? search.actor : undefined;
  const from = localDay(search.from) ? (search.from as string) : undefined;
  let to = localDay(search.to) ? (search.to as string) : undefined;
  // A range that ends before it starts: keep the start.
  if (from && to && to < from) to = undefined;
  return { action, actor, from, to };
}

/**
 * The API's time range for the chosen days: from midnight of the first day up to midnight
 * after the last (the API's `to` is exclusive), both in the viewer's time zone.
 */
export function auditRange(filters: AuditFilters): { from?: string; to?: string } {
  const from = localDay(filters.from);
  const to = localDay(filters.to, 1);
  return {
    ...(from ? { from: from.toISOString() } : {}),
    ...(to ? { to: to.toISOString() } : {}),
  };
}
