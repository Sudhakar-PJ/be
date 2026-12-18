import type { PatScope } from "@/lib/api/responses";

/*
 * Token scopes as people choose them: per area, no access, read, or read and write ("write"
 * implies "read" in the API). "*" is full access. The API also accepts the aliases task:* and
 * issues:* for tasks:*; tokens made elsewhere may carry them, so summaries read them as tasks.
 */
export const AREAS = [
  { key: "tasks", label: "Tasks" },
  { key: "projects", label: "Projects" },
  { key: "members", label: "Members" },
  { key: "webhooks", label: "Webhooks" },
] as const;
export type Area = (typeof AREAS)[number]["key"];
export type Access = "none" | "read" | "write";

export const ACCESS_LABEL: Record<Access, string> = {
  none: "No access",
  read: "Read",
  write: "Read and write",
};

export function toScopes(access: Record<Area, Access>): PatScope[] {
  return AREAS.flatMap(({ key }) =>
    access[key] === "none" ? [] : [`${key}:${access[key]}` as PatScope],
  );
}

/** "Full access", or "Tasks: read and write · Projects: read". */
export function describeScopes(scopes: readonly string[]): string {
  if (scopes.includes("*")) return "Full access";
  const level = new Map<string, Access>();
  for (const scope of scopes) {
    const [rawArea = "", action = ""] = scope.split(":");
    const area = rawArea === "task" || rawArea === "issues" ? "tasks" : rawArea;
    const access: Access = action === "read" ? "read" : "write"; // write or admin
    if (level.get(area) !== "write") level.set(area, access);
  }
  return AREAS.filter(({ key }) => level.has(key))
    .map(({ key, label }) => `${label}: ${ACCESS_LABEL[level.get(key) ?? "none"].toLowerCase()}`)
    .join(" · ");
}
