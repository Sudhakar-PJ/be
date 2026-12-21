import { createFileRoute, Outlet, redirect, useRouteContext } from "@tanstack/react-router";

import { AppShell } from "@/components/app-shell/app-shell";
import { ErrorState } from "@/components/states/error-state";
import { meQuery } from "@/features/account/me";
import { useSessionState } from "@/hooks/use-session-state";

// Everything behind sign-in. The guard runs on every navigation and whenever the session
// changes (create-app.ts invalidates the router), so a forced sign-out anywhere lands here.
export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location }) => {
    await context.session.boot();
    const state = context.session.getState();
    if (state.status === "signed-in") {
      // The user before the page: otherwise the "Confirm your email" banner arrives after the
      // page has painted and pushes it down (Lighthouse CLS 0.16 on a phone). The boot
      // refresh has already put the profile in the cache (create-app.ts), so this normally
      // sends nothing; "static": any cached copy will do (useMe refreshes it). It fetches
      // only if the refresh carried no profile. If that fails, the page draws anyway.
      await context.queryClient
        .query({ ...meQuery(context.api), staleTime: "static" })
        .catch(() => undefined);
      return;
    }
    if (state.status !== "signed-out") return;
    if (state.reason === "logout") throw redirect({ to: "/login" });
    throw redirect({
      to: "/login",
      search: {
        returnTo: location.href,
        ...(state.reason === "ended" ? { reason: "session-ended" as const } : {}),
      },
    });
  },
  component: AppLayout,
});

function AppLayout() {
  const state = useSessionState();
  const { session } = useRouteContext({ from: "__root__" });
  if (state.status === "unknown") {
    // Boot couldn't reach the API (offline, cold start timeout, 503): keep the session, retry.
    return (
      <main className="flex min-h-svh items-center justify-center p-6">
        <ErrorState as="page" error={state.bootError} onRetry={() => void session.boot()} />
      </main>
    );
  }
  return (
    <AppShell>
      <Outlet />
    </AppShell>
  );
}
