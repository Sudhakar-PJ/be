import type { NewPatScope } from "@/lib/api/responses";

/*
 * Token scopes as people choose them: per area, no access, read, or read and write ("write"
 * implies "read" in the API). "*" is full access. The API also accepts the aliases task:* and
 * issues:* for tasks:*; tokens made elsewhere may carry them, so summaries read them as tasks.
 */
export type Access = "none" | "read" | "write";

const ALL: readonly Access[] = ["none", "read", "write"];

/**
 * `levels`: what a new token can be given. Members is read-only: a token can list the
 * workspace's members, but changing them needs a signed-in person (the API has no
 * members:write).
 */
export const AREAS = [
  { key: "tasks", label: "Tasks", levels: ALL },
  { key: "projects", label: "Projects", levels: ALL },
  { key: "members", label: "Members", levels: ["none", "read"] as readonly Access[] },
  { key: "webhooks", label: "Webhooks", levels: ALL },
] as const;
export type Area = (typeof AREAS)[number]["key"];

/**
 * The areas a new token is offered. Webhooks only for owners and admins: a token can't do
 * more than its maker, and members can't manage webhooks.
 */
export function tokenAreas(admin: boolean) {
  return AREAS.filter(({ key }) => admin || key !== "webhooks");
}

export const ACCESS_LABEL: Record<Access, string> = {
  none: "No access",
  read: "Read",
  write: "Read and write",
};

export function toScopes(access: Record<Area, Access>): NewPatScope[] {
  return AREAS.flatMap(({ key }) =>
    access[key] === "none" ? [] : [`${key}:${access[key]}` as NewPatScope],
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
