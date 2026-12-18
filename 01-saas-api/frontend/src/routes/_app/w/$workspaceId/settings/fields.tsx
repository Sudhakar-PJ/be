import { createFileRoute } from "@tanstack/react-router";

import { CustomFields } from "@/features/settings/custom-fields";

export const Route = createFileRoute("/_app/w/$workspaceId/settings/fields")({
  staticData: { title: "Custom fields" },
  component: FieldsPage,
});

function FieldsPage() {
  const { workspaceId } = Route.useParams();
  return (
    <div className="max-w-4xl">
      <CustomFields workspaceId={workspaceId} />
    </div>
  );
}
