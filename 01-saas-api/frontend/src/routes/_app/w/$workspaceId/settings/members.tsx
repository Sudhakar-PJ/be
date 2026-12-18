import { createFileRoute } from "@tanstack/react-router";

import { Invitations } from "@/features/members/invitations";
import { MembersList } from "@/features/members/members-list";
import { useCurrentWorkspace } from "@/features/workspaces/use-current-workspace";

export const Route = createFileRoute("/_app/w/$workspaceId/settings/members")({
  staticData: { title: "Members" },
  component: MembersPage,
});

function MembersPage() {
  // The settings layout has checked the role.
  const workspace = useCurrentWorkspace();
  if (!workspace) return null;
  return (
    <div className="flex max-w-4xl flex-col gap-8">
      {/* Inviting is the frequent task; the member list can run long. */}
      <Invitations workspaceId={workspace.id} />
      <MembersList workspace={workspace} />
    </div>
  );
}
