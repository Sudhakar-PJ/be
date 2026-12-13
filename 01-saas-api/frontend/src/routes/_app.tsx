import { createFileRoute, Outlet, redirect, useRouteContext } from "@tanstack/react-router";

import { AppShell } from "@/components/app-shell/app-shell";
import { ErrorState } from "@/components/states/error-state";
import { useSessionState } from "@/hooks/use-session-state";

// Everything behind sign-in. The guard runs on every navigation and whenever the session
// changes (create-app.ts invalidates the router), so a forced sign-out anywhere lands here.
export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location }) => {
    await context.session.boot();
    const state = context.session.getState();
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
