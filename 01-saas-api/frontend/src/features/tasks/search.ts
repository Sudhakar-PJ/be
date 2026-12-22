import type { CustomField } from "@/lib/api/responses";
import type { IssueType, TaskPriority, TaskStatus } from "@/lib/api/types";

/*
 * The task list's filters and sort live in the URL, so a reload or a shared link shows the
 * same list. Validated by hand rather than with zod: route search validation ships in the
 * first-load bundle, and zod stays out of it. Anything unrecognised is dropped, never an error.
 */

/** How the list can be ordered. Newest first is the default, and isn't put in the URL. */
export const TASK_SORTS = ["newest", "oldest", "priority", "dueDate", "updated", "board"] as const;
export type TaskSort = (typeof TASK_SORTS)[number];

export interface TaskSearch {
  /** Free text, matched against title and description. */
  q?: string | undefined;
  /**
   * Status, priority and type take several values: a comma list in a fixed order
   * ("TODO,IN_PROGRESS"), as the API takes them. Read them with `listOf`.
   */
  status?: string | undefined;
  priority?: string | undefined;
  type?: string | undefined;
  /**
   * Who it's assigned to, one or several: "me", "unassigned" or members' user IDs, as a comma
   * list in the order they were picked ("me,unassigned"). Read it with `listOf`.
   */
  assignee?: string | undefined;
  /**
   * Custom field filters: field key → the options chosen (dropdown and multi-select fields).
   * A task matches when, for every field, its value is (or holds) any of them. An older
   * link's single option (`{"tier":"gold"}`) reads as a list of one.
   */
  cf?: Record<string, string[]> | undefined;
  /** The list's order (not a filter); undefined is newest first. */
  sort?: Exclude<TaskSort, "newest"> | undefined;
  /** The task open in the side sheet (not a filter). */
  task?: string | undefined;
}

export const STATUSES: readonly TaskStatus[] = [
  "BACKLOG",
  "TODO",
  "IN_PROGRESS",
  "IN_REVIEW",
  "DONE",
  "CANCELED",
];
export const PRIORITIES: readonly TaskPriority[] = ["URGENT", "HIGH", "MEDIUM", "LOW"];
export const TYPES: readonly IssueType[] = ["EPIC", "TASK", "BUG", "SUBTASK"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIELD_KEY = /^[a-z][a-z0-9_]{0,63}$/;
export const SEARCH_MAX = 200; // the backend's limit
/** The backend's limits: assignees in one filter; custom fields, and options per field. */
export const ASSIGNEE_MAX = 50;
export const CF_FIELDS_MAX = 10;
export const CF_OPTIONS_MAX = 20;

/**
 * The known values in a comma list (or an array, from an older or hand-made link), once
 * each and in the list's own order, joined again. Undefined when none are left.
 */
function someOf(list: readonly string[], value: unknown): string | undefined {
  const parts =
    typeof value === "string"
      ? value.split(",")
      : Array.isArray(value)
        ? value.filter((v): v is string => typeof v === "string")
        : [];
  const chosen = new Set(parts.map((part) => part.trim()));
  const kept = list.filter((item) => chosen.has(item));
  return kept.length > 0 ? kept.join(",") : undefined;
}

/** The values of a multi-value filter ("TODO,DONE" → ["TODO", "DONE"]). */
export function listOf<T extends string>(value: string | undefined): T[] {
  return value ? (value.split(",") as T[]) : [];
}

/** A multi-value filter from its values; undefined when none. */
export function joinList(values: readonly string[]): string | undefined {
  return values.length > 0 ? values.join(",") : undefined;
}

/** "me", "unassigned" and user IDs from a comma list (or an array), once each, in order. */
function assignees(value: unknown): string | undefined {
  const parts =
    typeof value === "string"
      ? value.split(",")
      : Array.isArray(value)
        ? value.filter((v): v is string => typeof v === "string")
        : [];
  const kept = new Set<string>();
  for (const raw of parts) {
    const part = raw.trim();
    if (part === "me" || part === "unassigned") kept.add(part);
    else if (UUID.test(part)) kept.add(part.toLowerCase());
  }
  return kept.size > 0 ? [...kept].slice(0, ASSIGNEE_MAX).join(",") : undefined;
}

function customFields(value: unknown): Record<string, string[]> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const out: Record<string, string[]> = {};
  for (const [key, chosen] of Object.entries(value)) {
    if (!FIELD_KEY.test(key)) continue;
    const list = (Array.isArray(chosen) ? chosen : [chosen]).filter(
      (option): option is string => typeof option === "string" && option.length > 0,
    );
    const options = [...new Set(list.map((option) => option.slice(0, 200)))];
    if (options.length > 0) out[key] = options.slice(0, CF_OPTIONS_MAX);
    if (Object.keys(out).length === CF_FIELDS_MAX) break;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Every key comes back, undefined when missing or invalid: the router lays the validated
 * search over the raw URL params, so a key left out would keep its raw (unchecked) value.
 */
export function parseTaskSearch(raw: Record<string, unknown>): TaskSearch {
  const q = typeof raw.q === "string" ? raw.q.trim().slice(0, SEARCH_MAX) : "";
  const sort = raw.sort;
  return {
    q: q || undefined,
    status: someOf(STATUSES, raw.status),
    priority: someOf(PRIORITIES, raw.priority),
    type: someOf(TYPES, raw.type),
    assignee: assignees(raw.assignee),
    cf: customFields(raw.cf),
    sort:
      typeof sort === "string" &&
      sort !== "newest" &&
      (TASK_SORTS as readonly string[]).includes(sort)
        ? (sort as TaskSearch["sort"])
        : undefined,
    task: typeof raw.task === "string" && UUID.test(raw.task) ? raw.task : undefined,
  };
}

const KEYS = ["q", "status", "priority", "type", "assignee", "cf"] as const;

/**
 * The params in use (filters, sort and the open task), without the undefined keys (and
 * anything else in the URL).
 */
export function activeFilters(search: TaskSearch): TaskSearch {
  return Object.fromEntries(
    [...KEYS, "sort" as const, "task" as const]
      .filter((key) => search[key] !== undefined)
      .map((key) => [key, search[key]]),
  );
}

export function hasFilters(search: TaskSearch): boolean {
  return KEYS.some((key) => search[key] !== undefined);
}

/**
 * What the list endpoint takes: comma lists for several values; custom fields as JSON, any
 * of a field's options (`customFieldAny`, which matches dropdowns and multi-selects alike).
 */
export function toListQuery(search: TaskSearch): {
  search?: string;
  status?: string;
  priority?: string;
  issueType?: string;
  assignee?: string;
  customFieldAny?: string;
  sort?: TaskSort;
} {
  const query: ReturnType<typeof toListQuery> = {};
  if (search.q) query.search = search.q;
  if (search.status) query.status = search.status;
  if (search.priority) query.priority = search.priority;
  if (search.type) query.issueType = search.type;
  if (search.assignee) query.assignee = search.assignee;
  if (search.cf) query.customFieldAny = JSON.stringify(search.cf);
  if (search.sort) query.sort = search.sort;
  return query;
}

/** Board order only means something inside one column: the list offers it for one status. */
export function canSortByBoard(search: TaskSearch): boolean {
  return listOf(search.status).length === 1;
}

/** Fields the list can filter on: any of the chosen options, each matched exactly. */
export function filterableFields(fields: CustomField[] | undefined): CustomField[] {
  return (fields ?? []).filter(
    (f) => (f.fieldType === "DROPDOWN" || f.fieldType === "MULTI_SELECT") && !!f.options?.length,
  );
}
