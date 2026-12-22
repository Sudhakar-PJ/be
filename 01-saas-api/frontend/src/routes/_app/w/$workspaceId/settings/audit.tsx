import { createFileRoute } from "@tanstack/react-router";

import { AuditLog } from "@/features/settings/audit-log";
import { validateAuditSearch } from "@/features/settings/audit-schema";

export const Route = createFileRoute("/_app/w/$workspaceId/settings/audit")({
  staticData: { title: "Audit log" },
  validateSearch: validateAuditSearch,
  component: AuditPage,
});

function AuditPage() {
  // The settings layout has checked the role (owners and admins).
  const { workspaceId } = Route.useParams();
  const filters = Route.useSearch();
  return (
    <div className="max-w-4xl">
      <AuditLog workspaceId={workspaceId} filters={filters} />
    </div>
  );
}
