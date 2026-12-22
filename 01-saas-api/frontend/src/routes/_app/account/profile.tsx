import { createFileRoute } from "@tanstack/react-router";

import { DeleteAccount } from "@/features/account/delete-account";
import { useMe } from "@/features/account/me";
import { Profile } from "@/features/account/profile";

export const Route = createFileRoute("/_app/account/profile")({
  staticData: { title: "Profile" },
  component: Page,
});

function Page() {
  // The layout waits for the profile. Coming back to the tab rechecks it: an email-change
  // link may have been used in another one.
  const me = useMe({ refetchOnFocus: true }).data;
  if (!me) return null;
  return (
    <div className="flex flex-col gap-10">
      <Profile me={me} />
      <DeleteAccount me={me} />
    </div>
  );
}
