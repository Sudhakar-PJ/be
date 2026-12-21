import { createFileRoute } from "@tanstack/react-router";

import { AccessTokens } from "@/features/integrations/tokens";

export const Route = createFileRoute("/_app/w/$workspaceId/settings/tokens")({
  staticData: { title: "Access tokens", openToMembers: true },
  component: Page,
});

function Page() {
  const { workspaceId } = Route.useParams();
  return (
    <div className="max-w-4xl">
      <AccessTokens workspaceId={workspaceId} />
    </div>
  );
}
