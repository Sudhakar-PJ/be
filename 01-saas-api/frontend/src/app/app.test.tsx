import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { notifyProblem } from "@/components/states/notify-problem";
import { unwrap } from "@/lib/api/client";
import { ApiProblem } from "@/lib/api/problem";
import { makeJwt } from "@/test/fixtures/jwt";
import { problem } from "@/test/fixtures/problem";
import { meHandler, workspacesHandler, refreshFails, tokenResponse } from "@/test/handlers/auth";
import { renderApp } from "@/test/render-app";
import { server } from "@/test/server";

function signedIn() {
  server.use(
    http.post("*/api/v1/auth/refresh", () => tokenResponse(makeJwt())),
    meHandler(),
    workspacesHandler(),
  );
}

describe("route guards", () => {
  it("sends a signed-out user to login, keeping where they were going", async () => {
    server.use(refreshFails(401, "REFRESH_TOKEN_REQUIRED"));
    const app = renderApp("/blocked?requires=sso");

    expect(await screen.findByRole("heading", { name: "Sign in to Docket" })).toBeInTheDocument();
    expect(app.location().pathname).toBe("/login");
    expect(app.location().search).toEqual({ returnTo: "/blocked?requires=sso" });
    expect(screen.queryByText("Your session ended")).not.toBeInTheDocument();
  });

  it("lands on 'session ended' when any call reports the session revoked", async () => {
    signedIn();
    server.use(http.get("*/api/v1/users/me", () => problem(401, "TOKEN_REVOKED")));
    const app = renderApp("/blocked?requires=mfa");

    expect(await screen.findByText("Your session ended")).toBeInTheDocument();
    expect(app.location().search).toEqual({
      returnTo: "/blocked?requires=mfa",
      reason: "session-ended",
    });
    expect(app.session.getAccessToken()).toBeNull();
  });

  it("signing out lands on a plain login page and clears cached data", async () => {
    signedIn();
    server.use(http.post("*/api/v1/auth/logout", () => HttpResponse.json({ status: "success" })));
    const user = userEvent.setup();
    const app = renderApp("/");
    await user.click(await screen.findByRole("button", { name: /^Account: Priya Raman/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));

    expect(await screen.findByRole("heading", { name: "Sign in to Docket" })).toBeInTheDocument();
    // The tab is named after the page.
    expect(document.title).toBe("Sign in to Docket");
    expect(app.location().search).toEqual({});
    // Nothing of the last user's stays in memory.
    expect(
      app.queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
    ).toEqual(expect.not.arrayContaining([expect.anything()]));
  });

  it("sends a signed-in user away from login to their return URL", async () => {
    signedIn();
    const app = renderApp("/login?returnTo=%2Fblocked%3Frequires%3Dsso");

    expect(await screen.findByText("This workspace requires single sign-on")).toBeInTheDocument();
    expect(app.location().href).toBe("/blocked?requires=sso");
  });

  it("never follows a return URL to another site", async () => {
    signedIn();
    const app = renderApp("/login?returnTo=https%3A%2F%2Fevil.example%2Fphish");

    expect(await screen.findByRole("heading", { name: "Welcome" })).toBeInTheDocument();
    expect(app.location().href).toBe("/");
  });

  it("shows a retry state when the API can't be reached at start, and recovers", async () => {
    let up = false;
    server.use(
      http.post("*/api/v1/auth/refresh", () =>
        up ? tokenResponse(makeJwt()) : problem(503, "SERVICE_OVERLOADED"),
      ),
      meHandler(),
      workspacesHandler(),
    );
    const user = userEvent.setup();
    renderApp("/");

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Docket is busy")).toBeInTheDocument();
    expect(within(alert).getByText(/0190c7e0-0000-7000-8000-000000000000/)).toBeInTheDocument();

    up = true;
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Welcome" })).toBeInTheDocument();
  });
});

describe("central problem handling", () => {
  it("routes a workspace policy refusal to the matching screen", async () => {
    signedIn();
    server.use(http.get("*/api/v1/projects", () => problem(403, "MFA_SETUP_REQUIRED")));
    const app = renderApp("/");
    await screen.findByRole("heading", { name: "Welcome" });

    await app.queryClient
      .query({
        queryKey: ["w", "w1", "projects"],
        queryFn: () =>
          unwrap(app.api.GET("/api/v1/projects", { params: { header: { "X-Tenant-ID": "w1" } } })),
      })
      .catch(() => undefined);

    expect(
      await screen.findByText("This workspace requires two-factor authentication"),
    ).toBeInTheDocument();
    expect(app.location().search).toEqual({ requires: "mfa-setup" });
  });

  it("bad search params on the blocked page go home instead of erroring", async () => {
    signedIn();
    const app = renderApp("/blocked?requires=everything");

    expect(await screen.findByRole("heading", { name: "Welcome" })).toBeInTheDocument();
    expect(app.location().pathname).toBe("/");
  });
});

describe("error toasts", () => {
  it("show what happened and the correlation ID, with a copy action", async () => {
    signedIn();
    renderApp("/");
    await screen.findByRole("heading", { name: "Welcome" });

    notifyProblem(
      new ApiProblem({
        status: 500,
        code: "INTERNAL_SERVER_ERROR",
        title: "Couldn't save the task",
        detail: "Something went wrong on our side.",
        correlationId: "0190c7e0-8a72-7888-ac3f-b9d1a34d6ca0",
      }),
    );

    expect(await screen.findByText("Couldn't save the task")).toBeInTheDocument();
    expect(screen.getByText(/ID 0190c7e0-8a72-7888-ac3f-b9d1a34d6ca0/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy details" })).toBeInTheDocument();
  });

  it("toast a failed mutation that has no error handling of its own", async () => {
    signedIn();
    server.use(http.post("*/api/v1/auth/logout", () => problem(500, "INTERNAL_SERVER_ERROR")));
    const app = renderApp("/");
    await screen.findByRole("heading", { name: "Welcome" });

    void app.queryClient
      .getMutationCache()
      .build(app.queryClient, {
        mutationFn: () =>
          Promise.reject(
            new ApiProblem({
              status: 500,
              code: "INTERNAL_SERVER_ERROR",
              title: "Couldn't archive the project",
              correlationId: "0190c7e0-1111-7000-8000-000000000000",
            }),
          ),
      })
      .execute(undefined)
      .catch(() => undefined);

    expect(await screen.findByText("Couldn't archive the project")).toBeInTheDocument();
    expect(screen.getByText(/ID 0190c7e0-1111/)).toBeInTheDocument();
  });
});
