import { createRouter, type RouterHistory } from "@tanstack/react-router";

import { createApiClient } from "@/lib/api/client";
import { qk } from "@/lib/api/query-keys";
import { userProfileSchema } from "@/lib/api/responses";
import type { Session } from "@/lib/api/session";
import { createQueryClient } from "@/lib/query-client";
import { routeTree } from "@/routeTree.gen";

import { handleProblem } from "./handle-problem";

export type ApiClient = ReturnType<typeof createApiClient>;

/** The app's wiring: one session, its API client, the Query cache and the router. */
export function createApp({ session, history }: { session: Session; history?: RouterHistory }) {
  const api = createApiClient({ session });
  const queryClient = createQueryClient(session, {
    // Called only after a query or mutation fails, by which time `router` exists.
    onProblem: (problem, from) => {
      handleProblem(problem, from, { router, queryClient });
    },
  });
  const router = createRouter({
    routeTree,
    context: { session, queryClient, api },
    ...(history ? { history } : {}),
    defaultPreload: "intent",
    scrollRestoration: true,
  });

  // A refresh carries the user's profile: on a page load that's the profile the signed-in
  // pages wait for, so they need no second request.
  session.onRefreshed((data) => {
    const user = userProfileSchema.safeParse((data as { user?: unknown } | null)?.user);
    if (user.success) queryClient.setQueryData(qk.me(), user.data);
  });

  // A session change re-runs the route guards: a forced sign-out lands on /login, a sign-in
  // in another tab leaves it.
  let lastStatus = session.getState().status;
  session.subscribe(() => {
    const status = session.getState().status;
    if (status !== lastStatus) void router.invalidate();
    lastStatus = status;
  });

  return { router, queryClient, api };
}

export type AppRouter = ReturnType<typeof createApp>["router"];

declare module "@tanstack/react-router" {
  interface Register {
    router: AppRouter;
  }
  interface StaticDataRouteOption {
    /** The page title in the top bar (the page's h1). */
    title?: string;
    /** A settings page members may open too (the rest are for owners and admins). */
    openToMembers?: boolean;
  }
}
