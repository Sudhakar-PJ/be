import { createFileRoute } from "@tanstack/react-router";

import { SecurityPolicies } from "@/features/settings/security-policies";
import { WorkspaceName } from "@/features/settings/workspace-general";
import { useCurrentWorkspace } from "@/features/workspaces/use-current-workspace";

export const Route = createFileRoute("/_app/w/$workspaceId/settings/general")({
  staticData: { title: "General" },
  component: GeneralPage,
});

function GeneralPage() {
  // The settings layout has checked the role.
  const workspace = useCurrentWorkspace();
  if (!workspace) return null;
  return (
    <div className="flex max-w-4xl flex-col gap-8">
      <WorkspaceName key={workspace.id} workspace={workspace} />
      <SecurityPolicies workspace={workspace} />
    </div>
  );
}
