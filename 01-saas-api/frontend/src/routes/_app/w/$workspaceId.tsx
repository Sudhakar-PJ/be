import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Navigate, Outlet, redirect } from "@tanstack/react-router";
import { useEffect } from "react";

import { showToast } from "@/components/states/notify-problem";
import { useWorkspaces } from "@/features/workspaces/api";
import { forgetLastWorkspace, rememberWorkspace } from "@/features/workspaces/last-workspace";
import { forgetWorkspace } from "@/lib/api/query-keys";

// Everything inside a workspace. The ID in the URL is the X-Tenant-ID every call sends.
export const Route = createFileRoute("/_app/w/$workspaceId")({
  beforeLoad: async ({ context, params }) => {
    // Loaded on demand: the workspace API brings zod, which stays out of the first-load bundle.
    const { workspacesQuery } = await import("@/features/workspaces/api");
    const workspaces = await context.queryClient.query(workspacesQuery(context.api));
    if (!workspaces.some((w) => w.id === params.workspaceId)) {
      forgetLastWorkspace(params.workspaceId);
      showToast((toast) => toast.error("You don't have access to that workspace"));
      throw redirect({ to: "/" });
    }
  },
  component: WorkspaceLayout,
});

function WorkspaceLayout() {
  const { workspaceId } = Route.useParams();
  const queryClient = useQueryClient();
  const { data } = useWorkspaces();

  useEffect(() => {
    rememberWorkspace(workspaceId);
    // Leaving this workspace (switching, or to a page outside it): nothing it loaded stays.
    return () => {
      forgetWorkspace(queryClient, workspaceId);
    };
  }, [workspaceId, queryClient]);

  // Removed from the workspace while here (the list was refetched without it).
  if (data && !data.some((w) => w.id === workspaceId)) return <Navigate to="/" />;
  return <Outlet />;
}
