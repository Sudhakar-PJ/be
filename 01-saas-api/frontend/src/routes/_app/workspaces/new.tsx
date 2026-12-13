import { createFileRoute } from "@tanstack/react-router";

import { CreateWorkspaceForm } from "@/features/workspaces/create-workspace-form";

export const Route = createFileRoute("/_app/workspaces/new")({
  staticData: { title: "New workspace" },
  component: NewWorkspace,
});

function NewWorkspace() {
  return (
    <div className="flex max-w-xl flex-col gap-6">
      <p className="text-sm text-muted-foreground">
        You'll be its owner, and can invite your team once it's created.
      </p>
      <CreateWorkspaceForm autoFocus />
    </div>
  );
}
