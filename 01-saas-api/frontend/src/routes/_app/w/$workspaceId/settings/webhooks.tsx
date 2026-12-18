import { createFileRoute } from "@tanstack/react-router";

import { Webhooks } from "@/features/integrations/webhooks";

export const Route = createFileRoute("/_app/w/$workspaceId/settings/webhooks")({
  staticData: { title: "Webhooks" },
  component: Page,
});

function Page() {
  const { workspaceId } = Route.useParams();
  return (
    <div className="max-w-4xl">
      <Webhooks workspaceId={workspaceId} />
    </div>
  );
}
