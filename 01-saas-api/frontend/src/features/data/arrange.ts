import type { TrashItem } from "@/lib/api/responses";

export interface Entry {
  item: TrashItem;
  /** A project's tasks deleted along with it: they come back with it. */
  withTasks: number;
  /** A task's project, when that is in the trash too: restore it first. */
  blockedBy: TrashItem | null;
  /** A task's project name, when known. */
  projectName: string | null;
}

/**
 * Tasks deleted with their project (same timestamp: one transaction) fold into the project's
 * row. A task deleted earlier, whose project was deleted later, points at the project.
 */
export function arrange(items: TrashItem[], liveName: (projectId: string) => string | null) {
  const projects = new Map(
    items.filter((i) => i.entityType === "PROJECT").map((p) => [p.id, p] as const),
  );
  const withTasks = new Map<string, number>();
  const entries: Entry[] = [];
  for (const item of items) {
    const project = item.entityType === "TASK" ? projects.get(item.projectId) : undefined;
    if (project && project.deletedAt === item.deletedAt) {
      withTasks.set(project.id, (withTasks.get(project.id) ?? 0) + 1);
      continue;
    }
    entries.push({
      item,
      withTasks: 0,
      blockedBy: project ?? null,
      projectName: item.entityType === "TASK" ? (project?.title ?? liveName(item.projectId)) : null,
    });
  }
  return entries.map((e) => ({ ...e, withTasks: withTasks.get(e.item.id) ?? 0 }));
}
