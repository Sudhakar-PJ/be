import { useMe } from "@/features/account/me";
import { useCurrentWorkspace } from "@/features/workspaces/use-current-workspace";
import type { Project } from "@/lib/api/responses";

import { useProjectMembers } from "./api";

/** What the signed-in user may do to this project. The server still has the last word. */
export function useProjectAccess(workspaceId: string, project: Project | undefined) {
  const workspace = useCurrentWorkspace();
  const me = useMe().data;
  const members = useProjectMembers(workspaceId, project?.id ?? "").data;
  const isLead =
    !!me &&
    !!project &&
    (project.leadId === me.id || !!members?.some((m) => m.userId === me.id && m.role === "LEAD"));
  const can = workspace?.can;
  return {
    /** Name and description: members and up. */
    edit: !!can?.edit,
    /** Visibility and lead: admins or the project's lead (PROJECT_LEAD_REQUIRED). */
    manage: !!can?.admin || (!!can?.edit && isLead),
    /** Archive, delete, project members: admins. */
    admin: !!can?.admin,
  };
}
