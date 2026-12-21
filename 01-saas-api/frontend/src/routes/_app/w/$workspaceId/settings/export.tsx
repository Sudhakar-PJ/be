import { createFileRoute } from "@tanstack/react-router";

import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { WorkspaceExport } from "@/features/data/export";
import { useCurrentWorkspace } from "@/features/workspaces/use-current-workspace";

export const Route = createFileRoute("/_app/w/$workspaceId/settings/export")({
  staticData: { title: "Export" },
  component: Page,
});

function Page() {
  // The settings layout has checked for owner or admin; export is the owner's alone.
  const workspace = useCurrentWorkspace();
  if (!workspace) return null;
  return (
    <div className="max-w-4xl">
      {workspace.can.own ? (
        <WorkspaceExport workspace={workspace} />
      ) : (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyTitle>Only owners can export the workspace</EmptyTitle>
            <EmptyDescription>Ask an owner of {workspace.name} for an export.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </div>
  );
}
