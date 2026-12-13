import type { CustomField, Task } from "@/lib/api/responses";
import type { IssueType, TaskPriority, TaskStatus } from "@/lib/api/types";

import type { TaskChanges } from "./detail-api";

/*
 * The task detail form, as plain values (what the inputs hold), and the two conversions:
 * task → values when it loads, values → the PATCH body when it's saved. Plus the three-way
 * merge for when someone else saved first.
 */

export type CustomValue = string | string[];

export interface TaskValues {
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  issueType: IssueType;
  assigneeId: string | null;
  parentTaskId: string | null;
  /** YYYY-MM-DD in the user's time zone, or "". */
  dueDate: string;
  /** Hours as typed, or "". */
  estimate: string;
  logged: string;
  custom: Record<string, CustomValue | undefined>;
}

/** The fields compared one by one; custom fields are compared per field key. */
export const FIELDS = [
  "title",
  "description",
  "status",
  "priority",
  "issueType",
  "assigneeId",
  "parentTaskId",
  "dueDate",
  "estimate",
  "logged",
] as const;
export type FieldName = (typeof FIELDS)[number];
/** A field in a merge: a regular field, or `custom.<fieldKey>`. */
export type MergeField = FieldName | `custom.${string}`;

const pad = (n: number) => String(n).padStart(2, "0");

/** An ISO timestamp as the local calendar date it falls on. */
export function localDate(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The end of a local calendar day: "due on the 15th" means by its end. */
export function endOfDay(date: string): string {
  return new Date(`${date}T23:59:59`).toISOString();
}

function customToValue(value: unknown): CustomValue | undefined {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) return value.map((v) => String(v));
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

export function taskToValues(task: Task, fields: readonly CustomField[]): TaskValues {
  return {
    title: task.title,
    description: task.description ?? "",
    status: task.status,
    priority: task.priority,
    issueType: task.issueType,
    assigneeId: task.assigneeId,
    parentTaskId: task.parentTaskId,
    dueDate: localDate(task.dueDate),
    estimate: task.estimatedHours === null ? "" : String(task.estimatedHours),
    logged: String(task.loggedHours),
    custom: Object.fromEntries(
      fields.map((f) => [f.fieldKey, customToValue(task.customFieldValues[f.fieldKey])]),
    ),
  };
}

function isEmpty(value: CustomValue | undefined): boolean {
  return value === undefined || value === "" || (Array.isArray(value) && value.length === 0);
}

/** Two values the same, treating every kind of empty as one. */
export function same(a: unknown, b: unknown): boolean {
  const norm = (v: unknown) =>
    v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0)
      ? null
      : Array.isArray(v)
        ? [...(v as string[])].sort()
        : v;
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

export function getField(values: TaskValues, field: MergeField): unknown {
  return field.startsWith("custom.")
    ? values.custom[field.slice("custom.".length)]
    : values[field as FieldName];
}

function setField(values: TaskValues, field: MergeField, value: unknown): TaskValues {
  if (field.startsWith("custom.")) {
    return {
      ...values,
      custom: { ...values.custom, [field.slice("custom.".length)]: value as CustomValue },
    };
  }
  return { ...values, [field]: value };
}

export function mergeFields(fields: readonly CustomField[]): MergeField[] {
  return [...FIELDS, ...fields.map((f): MergeField => `custom.${f.fieldKey}`)];
}

/**
 * The PATCH body that turns `from` into `to`: only the fields that differ. Custom field
 * values replace the task's whole set, so when any differs the full set goes, starting from
 * what the task holds (keeping values of fields this form doesn't know).
 */
export function changesBetween(
  from: TaskValues,
  to: TaskValues,
  fields: readonly CustomField[],
  stored: Record<string, unknown>,
): TaskChanges {
  const changes: TaskChanges = {};
  if (!same(from.title, to.title)) changes.title = to.title.trim();
  if (!same(from.description, to.description)) changes.description = to.description.trim() || null;
  if (from.status !== to.status) changes.status = to.status;
  if (from.priority !== to.priority) changes.priority = to.priority;
  if (from.issueType !== to.issueType) changes.issueType = to.issueType;
  if (!same(from.assigneeId, to.assigneeId)) changes.assigneeId = to.assigneeId;
  if (!same(from.parentTaskId, to.parentTaskId)) changes.parentTaskId = to.parentTaskId;
  if (!same(from.dueDate, to.dueDate)) changes.dueDate = to.dueDate ? endOfDay(to.dueDate) : null;
  if (!same(from.estimate, to.estimate)) {
    changes.estimatedHours = to.estimate.trim() ? Number(to.estimate) : null;
  }
  if (!same(from.logged, to.logged)) changes.loggedHours = Number(to.logged || 0);
  if (fields.some((f) => !same(from.custom[f.fieldKey], to.custom[f.fieldKey]))) {
    const known = new Set(fields.map((f) => f.fieldKey));
    const all: Record<string, unknown> = Object.fromEntries(
      Object.entries(stored).filter(([key]) => !known.has(key)),
    );
    for (const f of fields) {
      const value = to.custom[f.fieldKey];
      if (isEmpty(value)) continue;
      else if (f.fieldType === "NUMBER") all[f.fieldKey] = Number(value);
      else all[f.fieldKey] = typeof value === "string" ? value.trim() : value;
    }
    changes.customFieldValues = all;
  }
  return changes;
}

export interface Merge {
  /** Changed by both, to different values: the user picks. */
  conflicts: MergeField[];
  /** Changed only by the other person: kept. */
  theirs: MergeField[];
  /** Changed only by this user (or by both to the same value): kept. */
  mine: MergeField[];
  /** Theirs, with this user's non-conflicting changes applied. */
  merged: TaskValues;
}

/**
 * Three-way merge. `base` is what this user loaded, `mine` what they have now, `latest` what
 * the server holds after someone else's save.
 */
export function merge(
  base: TaskValues,
  mine: TaskValues,
  latest: TaskValues,
  fields: readonly CustomField[],
): Merge {
  const result: Merge = { conflicts: [], theirs: [], mine: [], merged: latest };
  for (const field of mergeFields(fields)) {
    const b = getField(base, field);
    const m = getField(mine, field);
    const t = getField(latest, field);
    const mineChanged = !same(b, m);
    const theirsChanged = !same(b, t);
    if (mineChanged && theirsChanged && !same(m, t)) result.conflicts.push(field);
    else if (mineChanged) {
      result.mine.push(field);
      result.merged = setField(result.merged, field, m);
    } else if (theirsChanged) result.theirs.push(field);
  }
  return result;
}

/** The merged values with the user's choice for each conflict ("mine" or "theirs"). */
export function resolve(
  merged: Merge,
  mine: TaskValues,
  choices: Partial<Record<MergeField, "mine" | "theirs">>,
): TaskValues {
  let values = merged.merged;
  for (const field of merged.conflicts) {
    if ((choices[field] ?? "mine") === "mine")
      values = setField(values, field, getField(mine, field));
  }
  return values;
}
