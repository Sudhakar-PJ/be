import { createFileRoute } from "@tanstack/react-router";

import { useMe } from "@/features/account/me";
import { ChangePassword } from "@/features/account/password";

export const Route = createFileRoute("/_app/account/security")({
  staticData: { title: "Security" },
  component: Page,
});

function Page() {
  // The layout waits for the profile.
  const me = useMe().data;
  if (!me) return null;
  return <ChangePassword me={me} />;
}
