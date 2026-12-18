import type { WorkspaceRole } from "@/lib/api/responses";

/*
 * What each role may do, for hiding actions. The server decides (403
 * INSUFFICIENT_PERMISSIONS); this only keeps people from reaching for buttons that will fail.
 * Roles rank OWNER > ADMIN > MEMBER > VIEWER.
 */
const RANK: Record<WorkspaceRole, number> = { VIEWER: 0, MEMBER: 1, ADMIN: 2, OWNER: 3 };

export function atLeast(role: WorkspaceRole, minimum: WorkspaceRole): boolean {
  return RANK[role] >= RANK[minimum];
}

export interface Permissions {
  /** Create and edit projects, tasks, comments. Not VIEWER. */
  edit: boolean;
  /** Invitations, settings, tokens, webhooks, trash. ADMIN and OWNER. */
  admin: boolean;
  /** Change roles, remove members, transfer ownership, delete the workspace. OWNER only. */
  own: boolean;
}

export function permissionsFor(role: WorkspaceRole): Permissions {
  return {
    edit: atLeast(role, "MEMBER"),
    admin: atLeast(role, "ADMIN"),
    own: role === "OWNER",
  };
}

export const ROLE_LABEL: Record<WorkspaceRole, string> = {
  OWNER: "Owner",
  ADMIN: "Admin",
  MEMBER: "Member",
  VIEWER: "Viewer",
};
