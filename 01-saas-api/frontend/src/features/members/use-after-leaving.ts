import { useNavigate, useRouteContext } from "@tanstack/react-router";

import { showToast } from "@/components/states/notify-problem";
import { forgetLastWorkspace } from "@/features/workspaces/last-workspace";
import { forgetWorkspace, qk } from "@/lib/api/query-keys";

/** After you leave a workspace: forget it, say so, and go home. */
export function useAfterLeaving() {
  const { queryClient } = useRouteContext({ from: "__root__" });
  const navigate = useNavigate();
  return async (workspaceId: string, workspaceName: string) => {
    forgetWorkspace(queryClient, workspaceId);
    forgetLastWorkspace(workspaceId);
    await queryClient.invalidateQueries({ queryKey: qk.workspaces() });
    showToast((toast) => toast.success(`You left ${workspaceName}`));
    await navigate({ to: "/", replace: true });
  };
}
