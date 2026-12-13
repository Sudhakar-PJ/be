import { createFileRoute, redirect } from "@tanstack/react-router";

import { CreateWorkspaceForm } from "@/features/workspaces/create-workspace-form";
import { readLastWorkspace } from "@/features/workspaces/last-workspace";

export const Route = createFileRoute("/_app/")({
  staticData: { title: "Welcome" },
  // In a workspace already: open the last one used (or the newest).
  beforeLoad: async ({ context }) => {
    // Loaded on demand: the workspace API brings zod, which stays out of the first-load bundle.
    const { workspacesQuery } = await import("@/features/workspaces/api");
    const workspaces = await context.queryClient.query(workspacesQuery(context.api));
    const first = workspaces[0];
    if (!first) return;
    const last = readLastWorkspace();
    const target = workspaces.find((w) => w.id === last) ?? first;
    throw redirect({ to: "/w/$workspaceId", params: { workspaceId: target.id } });
  },
  component: Welcome,
});

function Welcome() {
  return (
    <div className="flex max-w-xl flex-col gap-6">
      <section className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold">Create your first workspace</h2>
        <p className="text-sm text-muted-foreground">
          A workspace holds your team's projects and tasks. Joining a teammate's instead? Open the
          invitation link they sent you.
        </p>
      </section>
      <CreateWorkspaceForm autoFocus />
    </div>
  );
}
