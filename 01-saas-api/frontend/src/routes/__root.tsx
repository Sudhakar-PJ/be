import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, Link, Outlet, useRouter } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

import { ErrorState } from "@/components/states/error-state";
import { Spinner } from "@/components/ui/spinner";
import type { ApiClient } from "@/app/create-app";
import type { Session } from "@/lib/api/session";

export interface RouterContext {
  session: Session;
  queryClient: QueryClient;
  api: ApiClient;
}

export const Route = createRootRouteWithContext<RouterContext>()({
  component: Root,
  notFoundComponent: NotFound,
  errorComponent: RootError,
  // Shown only if a route takes longer than the router's pending delay (boot on a cold API).
  pendingComponent: Loading,
});

// Toasts aren't needed for the first paint: their code loads right after it.
const Toaster = lazy(() => import("@/components/ui/sonner").then((m) => ({ default: m.Toaster })));

function Root() {
  return (
    <>
      <Outlet />
      {/* Mounted once, outside any dialog or portal (ask-sonner). */}
      <Suspense fallback={null}>
        <Toaster />
      </Suspense>
    </>
  );
}

function Loading() {
  return (
    <div className="flex min-h-svh items-center justify-center" role="status">
      <Spinner aria-hidden />
      <span className="sr-only">Loading Docket</span>
    </div>
  );
}

function RootError({ error }: { error: unknown }) {
  const router = useRouter();
  return (
    <main className="flex min-h-svh items-center justify-center p-6">
      <ErrorState as="page" error={error} onRetry={() => void router.invalidate()} />
    </main>
  );
}

function NotFound() {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-2 p-6">
      <h1 className="text-lg font-medium">Page not found</h1>
      <p className="text-sm text-muted-foreground">
        The link may be wrong, or the page was moved or deleted.
      </p>
      <Link to="/" className="text-sm text-primary underline-offset-4 hover:underline">
        Go to home
      </Link>
    </main>
  );
}
