import { createFileRoute, Link, Outlet } from "@tanstack/react-router";

import { ErrorState } from "@/components/states/error-state";
import { Skeleton } from "@/components/ui/skeleton";
import { useMe } from "@/features/account/me";

export const Route = createFileRoute("/_app/account")({
  staticData: { title: "Your account" },
  component: AccountLayout,
});

// The settings and project tabs' look.
const tab =
  "-mb-px inline-flex h-9 shrink-0 items-center border-b-2 border-transparent px-1 text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:rounded-sm focus-visible:ring-3 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none data-[status=active]:border-primary data-[status=active]:font-medium data-[status=active]:text-foreground";

/** The signed-in user's own pages: not tied to a workspace. */
function AccountLayout() {
  const me = useMe();
  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <nav aria-label="Account sections" className="relative flex gap-4 overflow-x-auto border-b">
        <Link to="/account/profile" className={tab}>
          Profile
        </Link>
        <Link to="/account/security" className={tab}>
          Security
        </Link>
        <Link to="/account/activity" className={tab}>
          Activity
        </Link>
      </nav>
      {me.isPending ? (
        <Skeleton className="h-40 w-full" />
      ) : me.isError ? (
        <ErrorState error={me.error} onRetry={() => void me.refetch()} />
      ) : (
        <Outlet />
      )}
    </div>
  );
}
