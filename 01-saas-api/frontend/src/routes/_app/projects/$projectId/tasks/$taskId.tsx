import { createFileRoute, redirect } from "@tanstack/react-router";

import { showToast } from "@/components/states/notify-problem";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The task link in emails: /projects/{projectId}/tasks/{taskId}?workspace={tenantId}. It
 * names the workspace, so it goes straight to the task's page there; the workspace route
 * checks the user still belongs to it. Signed out, the app guard sends them to sign in first
 * and back here after.
 */
export const Route = createFileRoute("/_app/projects/$projectId/tasks/$taskId")({
  validateSearch: (raw: Record<string, unknown>): { workspace?: string | undefined } => ({
    workspace:
      typeof raw.workspace === "string" && UUID.test(raw.workspace) ? raw.workspace : undefined,
  }),
  beforeLoad: ({ params, search }) => {
    if (!search.workspace || !UUID.test(params.projectId) || !UUID.test(params.taskId)) {
      showToast((toast) =>
        toast.error("That task link isn't complete", {
          description: "Open the task from its project instead.",
        }),
      );
      throw redirect({ to: "/", replace: true });
    }
    throw redirect({
      to: "/w/$workspaceId/projects/$projectId/tasks/$taskId",
      params: {
        workspaceId: search.workspace,
        projectId: params.projectId,
        taskId: params.taskId,
      },
      replace: true,
    });
  },
});
