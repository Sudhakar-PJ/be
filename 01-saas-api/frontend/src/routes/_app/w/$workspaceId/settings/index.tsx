import { createFileRoute, Navigate } from "@tanstack/react-router";

import { useCurrentWorkspace } from "@/features/workspaces/use-current-workspace";

export const Route = createFileRoute("/_app/w/$workspaceId/settings/")({
  // Only sends people on: owners and admins to Members, members to their access tokens.
  staticData: { openToMembers: true },
  component: SettingsIndex,
});

function SettingsIndex() {
  const params = Route.useParams();
  const workspace = useCurrentWorkspace();
  if (!workspace) return null;
  return (
    <Navigate
      to={
        workspace.can.admin ? "/w/$workspaceId/settings/members" : "/w/$workspaceId/settings/tokens"
      }
      params={params}
      replace
    />
  );
}
