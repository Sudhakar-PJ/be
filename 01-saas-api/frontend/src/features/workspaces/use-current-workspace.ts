import { useParams } from "@tanstack/react-router";

import type { WorkspaceWithRole } from "@/lib/api/responses";

import { useWorkspaces } from "./api";
import { permissionsFor, type Permissions } from "./permissions";

export type CurrentWorkspace = WorkspaceWithRole & { can: Permissions };

/**
 * The workspace in the URL, with the user's role and what it allows. Read from the
 * workspaces query, so a role change (refetched after a 403) shows up everywhere at once.
 * Null outside /w/$workspaceId, or while the list loads.
 */
export function useCurrentWorkspace(): CurrentWorkspace | null {
  const params: { workspaceId?: string } = useParams({ strict: false });
  const { data } = useWorkspaces();
  const workspace = params.workspaceId ? data?.find((w) => w.id === params.workspaceId) : undefined;
  return workspace ? { ...workspace, can: permissionsFor(workspace.role) } : null;
}
