import type { TrashItem } from "@/lib/api/responses";

export interface Entry {
  item: TrashItem;
  /** A project's tasks deleted along with it: they come back with it. */
  withTasks: number;
  /** A task's subtasks deleted along with it: they come back with it. */
  withSubtasks: number;
  /** What has to be restored first: the task's project, or its parent task's row. */
  blockedBy: { kind: "project" | "parent"; row: TrashItem } | null;
  /** A subtask's parent, when that is in the trash too (folded or not). */
  parent: TrashItem | null;
}

/** "API-12" for a task; a project's key for a project. */
export function itemKey(item: TrashItem): string {
  return item.taskNumber === null
    ? item.projectKey
    : `${item.projectKey}-${String(item.taskNumber)}`;
}

/** A subtask's parent's key, such as WEB-7, whether or not the parent is in the trash. */
export function parentKey(item: TrashItem): string | null {
  return item.parentTaskNumber === null
    ? null
    : `${item.projectKey}-${String(item.parentTaskNumber)}`;
}

/**
 * One delete stamps everything it removes with one timestamp (one transaction): a project's
 * tasks, a task's subtasks. Those fold into the row of what was deleted (they come back with
 * it). Something deleted earlier, whose project or parent was deleted later, points at that
 * row: restore it first.
 */
export function arrange(items: TrashItem[]): Entry[] {
  const byId = new Map(items.map((i) => [i.id, i] as const));
  // The row a folded item comes back with; for a row, itself.
  const rowOf = new Map<string, TrashItem>();
  const root = (item: TrashItem): TrashItem => {
    const known = rowOf.get(item.id);
    if (known) return known;
    let row = item;
    if (item.entityType === "TASK") {
      const project = byId.get(item.projectId);
      const parent = item.parentTaskId ? byId.get(item.parentTaskId) : undefined;
      if (project && project.deletedAt === item.deletedAt) row = project;
      else if (parent && parent.deletedAt === item.deletedAt) row = root(parent);
    }
    rowOf.set(item.id, row);
    return row;
  };

  const tasks = new Map<string, number>();
  const subtasks = new Map<string, number>();
  const rows: TrashItem[] = [];
  for (const item of items) {
    const row = root(item);
    if (row === item) rows.push(item);
    else if (row.entityType === "PROJECT") tasks.set(row.id, (tasks.get(row.id) ?? 0) + 1);
    else subtasks.set(row.id, (subtasks.get(row.id) ?? 0) + 1);
  }

  return rows.map((item) => {
    const project = item.entityType === "TASK" ? byId.get(item.projectId) : undefined;
    const parent = item.parentTaskId ? (byId.get(item.parentTaskId) ?? null) : null;
    return {
      item,
      withTasks: tasks.get(item.id) ?? 0,
      withSubtasks: subtasks.get(item.id) ?? 0,
      blockedBy: project
        ? { kind: "project" as const, row: root(project) }
        : parent
          ? { kind: "parent" as const, row: root(parent) }
          : null,
      parent,
    };
  });
}

/**
 * The items safe to arrange while more pages wait. Items sharing the last loaded timestamp
 * may belong with rows on the next page (a project sorts after the tasks deleted with it),
 * so they wait for it.
 */
export function settled(items: TrashItem[], more: boolean): TrashItem[] {
  const last = items.at(-1);
  if (!more || !last) return items;
  return items.filter((i) => i.deletedAt !== last.deletedAt);
}
