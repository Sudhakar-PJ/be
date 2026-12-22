import { createFileRoute } from "@tanstack/react-router";

import { useMe } from "@/features/account/me";
import { TwoStepVerification } from "@/features/account/mfa";
import { ChangePassword } from "@/features/account/password";
import { Sessions } from "@/features/account/sessions";

export const Route = createFileRoute("/_app/account/security")({
  staticData: { title: "Security" },
  component: Page,
});

function Page() {
  // The layout waits for the profile.
  const me = useMe().data;
  if (!me) return null;
  return (
    <div className="flex flex-col gap-10">
      <ChangePassword me={me} />
      <TwoStepVerification me={me} />
      <Sessions />
    </div>
  );
}
