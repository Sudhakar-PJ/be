import { createFileRoute } from "@tanstack/react-router";

import { Trash } from "@/features/data/trash";

export const Route = createFileRoute("/_app/w/$workspaceId/settings/trash")({
  staticData: { title: "Trash" },
  component: Page,
});

function Page() {
  const { workspaceId } = Route.useParams();
  return (
    <div className="max-w-4xl">
      <Trash workspaceId={workspaceId} />
    </div>
  );
}
