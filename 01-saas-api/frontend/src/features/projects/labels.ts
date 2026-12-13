import type { ProjectRole } from "@/lib/api/responses";

export const PROJECT_ROLE_LABEL: Record<ProjectRole, string> = {
  LEAD: "Lead",
  CONTRIBUTOR: "Contributor",
  VIEWER: "Viewer",
};
