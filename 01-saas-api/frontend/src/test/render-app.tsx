import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render } from "@testing-library/react";

import { createApp } from "@/app/create-app";
import { createSession } from "@/lib/api/session";

let serial = 0;

/** The whole app at `path`: real router, real session and Query cache; MSW is the network. */
export function renderApp(path: string) {
  serial += 1;
  const name = `app-test-${String(serial)}`;
  const session = createSession({ channelName: name, lockName: name });
  const history = createMemoryHistory({ initialEntries: [path] });
  const app = createApp({ session, history });
  const view = render(
    <QueryClientProvider client={app.queryClient}>
      <RouterProvider router={app.router} />
    </QueryClientProvider>,
  );
  const location = () => app.router.state.location;
  return { ...app, session, view, location };
}
