import type { QueryClient } from "@tanstack/react-query";
import type { AnyRouter } from "@tanstack/react-router";
import { notifyProblem, showToast } from "@/components/states/notify-problem";
import { classifyProblem } from "@/lib/api/errors";
import type { ApiProblem } from "@/lib/api/problem";
import { forgetLastWorkspace } from "@/features/workspaces/last-workspace";
import { forgetWorkspace, qk } from "@/lib/api/query-keys";
import type { ProblemSource } from "@/lib/query-client";

function activeWorkspaceId(router: AnyRouter): string | undefined {
  for (const match of router.state.matches) {
    const id = (match.params as Record<string, string | undefined>).workspaceId;
    if (id) return id;
  }
  return undefined;
}

/**
 * The central half of error handling. Session codes never get here (the API client and the
 * session handle them). Queries show their own error state; a mutation without its own
 * onError gets a toast.
 */
export function handleProblem(
  problem: ApiProblem,
  from: ProblemSource,
  { router, queryClient }: { router: AnyRouter; queryClient: QueryClient },
) {
  const action = classifyProblem(problem);
  if (action.kind === "workspace-policy") {
    void router.navigate({ to: "/blocked", search: { requires: action.requires } });
    return;
  }
  if (action.kind === "workspace-lost") {
    const id = activeWorkspaceId(router);
    if (id) {
      forgetWorkspace(queryClient, id);
      forgetLastWorkspace(id);
    }
    // Refetched on the way Home, without the lost workspace, so Home picks another one.
    queryClient.removeQueries({ queryKey: qk.workspaces() });
    showToast((toast) => toast.error("You no longer have access to that workspace"));
    void router.navigate({ to: "/" });
    return;
  }
  if (action.kind === "not-allowed") {
    // The role may have changed while the page was open: refetch it, so actions the new role
    // can't take disappear.
    void queryClient.invalidateQueries({ queryKey: qk.workspaces() });
    if (from.source === "mutation" && !from.handledLocally) {
      showToast((toast) =>
        toast.error("You don't have permission to do that", {
          description: "Your role in this workspace may have changed.",
        }),
      );
    }
    return;
  }
  if (from.source === "mutation" && !from.handledLocally) notifyProblem(problem);
}
