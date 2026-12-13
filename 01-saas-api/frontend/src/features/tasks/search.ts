import type { CustomField } from "@/lib/api/responses";
import type { IssueType, TaskPriority, TaskStatus } from "@/lib/api/types";

/*
 * The task list's filters live in the URL, so a reload or a shared link shows the same list.
 * Validated by hand rather than with zod: route search validation ships in the first-load
 * bundle, and zod stays out of it. Anything unrecognised is dropped, never an error.
 */
export interface TaskSearch {
  /** Free text, matched against title and description. */
  q?: string | undefined;
  status?: TaskStatus | undefined;
  priority?: TaskPriority | undefined;
  type?: IssueType | undefined;
  /** "me", "unassigned" or a member's user ID. */
  assignee?: string | undefined;
  /** Custom field filters: field key → chosen option (dropdown and multi-select fields). */
  cf?: Record<string, string> | undefined;
  /** The task open in the side sheet (not a filter). */
  task?: string | undefined;
}

const STATUSES: readonly TaskStatus[] = [
  "BACKLOG",
  "TODO",
  "IN_PROGRESS",
  "IN_REVIEW",
  "DONE",
  "CANCELED",
];
const PRIORITIES: readonly TaskPriority[] = ["URGENT", "HIGH", "MEDIUM", "LOW"];
const TYPES: readonly IssueType[] = ["EPIC", "TASK", "BUG", "SUBTASK"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIELD_KEY = /^[a-z][a-z0-9_]{0,63}$/;
export const SEARCH_MAX = 200; // the backend's limit

function oneOf<T extends string>(list: readonly T[], value: unknown): T | undefined {
  return typeof value === "string" && (list as readonly string[]).includes(value)
    ? (value as T)
    : undefined;
}

function customFields(value: unknown): Record<string, string> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, option] of Object.entries(value)) {
    if (FIELD_KEY.test(key) && typeof option === "string" && option.length > 0) {
      out[key] = option.slice(0, 200);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Every key comes back, undefined when missing or invalid: the router lays the validated
 * search over the raw URL params, so a key left out would keep its raw (unchecked) value.
 */
export function parseTaskSearch(raw: Record<string, unknown>): TaskSearch {
  const q = typeof raw.q === "string" ? raw.q.trim().slice(0, SEARCH_MAX) : "";
  const assignee = raw.assignee;
  return {
    q: q || undefined,
    status: oneOf(STATUSES, raw.status),
    priority: oneOf(PRIORITIES, raw.priority),
    type: oneOf(TYPES, raw.type),
    assignee:
      typeof assignee === "string" &&
      (assignee === "me" || assignee === "unassigned" || UUID.test(assignee))
        ? assignee
        : undefined,
    cf: customFields(raw.cf),
    task: typeof raw.task === "string" && UUID.test(raw.task) ? raw.task : undefined,
  };
}

const KEYS = ["q", "status", "priority", "type", "assignee", "cf"] as const;

/**
 * The params in use (filters and the open task), without the undefined keys (and anything
 * else in the URL).
 */
export function activeFilters(search: TaskSearch): TaskSearch {
  return Object.fromEntries(
    [...KEYS, "task" as const]
      .filter((key) => search[key] !== undefined)
      .map((key) => [key, search[key]]),
  );
}

export function hasFilters(search: TaskSearch): boolean {
  return KEYS.some((key) => search[key] !== undefined);
}

/** What the list endpoint takes: one value per filter; custom fields as a JSON object. */
export function toListQuery(
  search: TaskSearch,
  multiSelectKeys: ReadonlySet<string>,
): {
  search?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  issueType?: IssueType;
  assignee?: string;
  customField?: string;
} {
  const query: ReturnType<typeof toListQuery> = {};
  if (search.q) query.search = search.q;
  if (search.status) query.status = search.status;
  if (search.priority) query.priority = search.priority;
  if (search.type) query.issueType = search.type;
  if (search.assignee) query.assignee = search.assignee;
  if (search.cf) {
    // JSON containment: a multi-select value matches when its array holds the option.
    const filter = Object.fromEntries(
      Object.entries(search.cf).map(([key, option]) => [
        key,
        multiSelectKeys.has(key) ? [option] : option,
      ]),
    );
    query.customField = JSON.stringify(filter);
  }
  return query;
}

/** Fields the list can filter on: one chosen option, matched exactly. */
export function filterableFields(fields: CustomField[] | undefined): CustomField[] {
  return (fields ?? []).filter(
    (f) => (f.fieldType === "DROPDOWN" || f.fieldType === "MULTI_SELECT") && !!f.options?.length,
  );
}
