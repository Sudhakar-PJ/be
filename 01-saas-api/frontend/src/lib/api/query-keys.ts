import type { QueryClient } from "@tanstack/react-query";

// Every workspace-scoped key starts with ["w", tenantId], so leaving a workspace drops all of
// its data in one call. Filters, sort and cursor come from the URL and go into the key.
export const qk = {
  me: () => ["me"] as const,
  securityEvents: () => ["me", "security-events"] as const,
  workspaces: () => ["workspaces"] as const,
  w: (tenantId: string) => ["w", tenantId] as const,
  projects: (tenantId: string, filters?: object) =>
    ["w", tenantId, "projects", filters ?? {}] as const,
  project: (tenantId: string, projectId: string) => ["w", tenantId, "project", projectId] as const,
  projectMembers: (tenantId: string, projectId: string) =>
    ["w", tenantId, "project", projectId, "members"] as const,
  members: (tenantId: string) => ["w", tenantId, "members"] as const,
  invitations: (tenantId: string) => ["w", tenantId, "invitations"] as const,
  customFields: (tenantId: string, projectId: string) =>
    ["w", tenantId, "project", projectId, "custom-fields"] as const,
  /** Every definition in the workspace, any scope (settings). */
  allCustomFields: (tenantId: string) => ["w", tenantId, "custom-fields"] as const,
  pats: (tenantId: string) => ["w", tenantId, "pats"] as const,
  webhooks: (tenantId: string) => ["w", tenantId, "webhooks"] as const,
  webhookDeliveries: (tenantId: string, webhookId: string) =>
    ["w", tenantId, "webhooks", webhookId, "deliveries"] as const,
  trash: (tenantId: string) => ["w", tenantId, "trash"] as const,
  tasks: (tenantId: string, filters?: object) => ["w", tenantId, "tasks", filters ?? {}] as const,
  task: (tenantId: string, taskId: string) => ["w", tenantId, "task", taskId] as const,
  // Under the task's key: invalidating a task refreshes its subtasks, relations and history.
  taskPart: (tenantId: string, taskId: string, part: "subtasks" | "relations" | "activity") =>
    ["w", tenantId, "task", taskId, part] as const,
};

/** Switching away, or TENANT_ACCESS_DENIED: nothing from that workspace stays in memory. */
export function forgetWorkspace(queryClient: QueryClient, tenantId: string) {
  queryClient.removeQueries({ queryKey: qk.w(tenantId) });
}
