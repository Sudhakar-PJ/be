import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";

import { readLastWorkspace } from "@/features/workspaces/last-workspace";
import { makeJwt } from "@/test/fixtures/jwt";
import { problem } from "@/test/fixtures/problem";
import { tenantRow, workspaceRow } from "@/test/fixtures/workspace";
import { userProfile } from "@/test/fixtures/user";
import { refreshFails, sessionResponse, tokenResponse } from "@/test/handlers/auth";
import { renderApp } from "@/test/render-app";
import { server } from "@/test/server";

const TOKEN = "inv_9f8e7d6c5b4a39281706f5e4d3c2b1a0";
const PATH = `/invitations/${TOKEN}`;
const JOINED = workspaceRow({
  id: "0190c7e0-0000-7000-8000-0000000000w9",
  name: "Harbor Labs",
  slug: "harbor-labs",
  role: "MEMBER",
});

const PREVIEW = {
  tenantName: "Harbor Labs",
  role: "MEMBER",
  inviterName: "Dana Whitfield",
  expiresAt: "2026-12-20T09:30:00.000Z",
};

function previewAnswers(
  respond: () => Response = () =>
    HttpResponse.json({ status: "success", data: { invitation: PREVIEW } }),
) {
  server.use(http.get("*/api/v1/invitations/:token", respond));
}

/** Signed in as `profile`; the workspace list gains Harbor Labs once the invite is accepted. */
function signedIn(profile = userProfile()) {
  const state = { joined: false, accepts: 0, profile };
  server.use(
    http.post("*/api/v1/auth/refresh", () => tokenResponse(makeJwt())),
    http.get("*/api/v1/users/me", () =>
      HttpResponse.json({ status: "success", data: { user: state.profile } }),
    ),
    http.get("*/api/v1/tenants", () =>
      HttpResponse.json({ status: "success", data: { tenants: state.joined ? [JOINED] : [] } }),
    ),
    http.get("*/api/v1/tenants/:id", () =>
      HttpResponse.json({
        status: "success",
        data: { tenant: { ...tenantRow(JOINED), member_count: 5, project_count: 0 } },
      }),
    ),
  );
  return state;
}

function acceptAnswers(state: { joined: boolean; accepts: number }, respond?: () => Response) {
  server.use(
    http.post("*/api/v1/invitations/:token/accept", ({ params }) => {
      state.accepts += 1;
      expect(params.token).toBe(TOKEN);
      if (respond) return respond();
      state.joined = true;
      return HttpResponse.json({
        status: "success",
        data: { tenantId: JOINED.id, tenantName: "Harbor Labs", role: "MEMBER" },
      });
    }),
  );
}

beforeEach(() => {
  localStorage.clear();
});

describe("signed out", () => {
  beforeEach(() => {
    server.use(refreshFails(401, "REFRESH_TOKEN_REQUIRED"));
  });

  it("previews the invitation and offers sign-up and sign-in that come back here", async () => {
    previewAnswers();
    renderApp(PATH);

    expect(
      await screen.findByRole("heading", { name: "Join Harbor Labs on Docket" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Dana Whitfield invited you to work together in Docket."),
    ).toBeVisible();
    const details = screen.getByText("Your role").closest("dl") as HTMLElement;
    expect(within(details).getByText("Member")).toBeVisible();
    expect(within(details).getByText("Dana Whitfield")).toBeVisible();

    const back = `returnTo=${encodeURIComponent(`/invitations/${TOKEN}`)}`;
    expect(screen.getByRole("link", { name: "Create account" })).toHaveAttribute(
      "href",
      `/signup?${back}`,
    );
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", `/login?${back}`);
  });

  it("returns to the invitation after signing in", async () => {
    previewAnswers();
    const state = signedIn();
    server.use(
      refreshFails(401, "REFRESH_TOKEN_REQUIRED"),
      http.post("*/api/v1/auth/login", () => sessionResponse(makeJwt())),
    );
    acceptAnswers(state);
    const user = userEvent.setup();
    const app = renderApp(PATH);

    await user.click(await screen.findByRole("link", { name: "Sign in" }));
    await user.type(await screen.findByLabelText("Email"), "priya@harborlabs.dev");
    await user.type(screen.getByLabelText("Password", { exact: true }), "long enough password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("heading", { name: "Join Harbor Labs" })).toBeInTheDocument();
    expect(app.location().pathname).toBe(PATH);
  });

  it("says an expired, withdrawn or used invitation can't be used, and what to do", async () => {
    previewAnswers(() => problem(404, "INVALID_INVITATION"));
    renderApp(PATH);

    expect(
      await screen.findByRole("heading", { name: "This invitation can't be used" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Ask the person who invited you/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
  });

  it("offers a retry when the preview fails for another reason", async () => {
    let calls = 0;
    previewAnswers(() => {
      calls += 1;
      return calls === 1
        ? problem(400, "VALIDATION_ERROR")
        : HttpResponse.json({ status: "success", data: { invitation: PREVIEW } });
    });
    const user = userEvent.setup();
    renderApp(PATH);

    await user.click(await screen.findByRole("button", { name: /try again/i }));
    expect(
      await screen.findByRole("heading", { name: "Join Harbor Labs on Docket" }),
    ).toBeInTheDocument();
  });
});

describe("signed in", () => {
  it("joins, then opens the workspace", async () => {
    previewAnswers();
    const state = signedIn();
    acceptAnswers(state);
    const user = userEvent.setup();
    const app = renderApp(PATH);

    expect(await screen.findByText("priya@harborlabs.dev")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Join workspace" }));

    expect(await screen.findByText("You're in Harbor Labs")).toBeInTheDocument();
    await waitFor(() => {
      expect(app.location().pathname).toBe(`/w/${JOINED.id}`);
    });
    expect(await screen.findByRole("heading", { name: "Harbor Labs" })).toBeInTheDocument();
    expect(readLastWorkspace()).toBe(JOINED.id);
    expect(state.accepts).toBe(1);
  });

  it("keeps the invitation token out of the query cache", async () => {
    previewAnswers();
    const state = signedIn();
    acceptAnswers(state);
    const user = userEvent.setup();
    const app = renderApp(PATH);

    await user.click(await screen.findByRole("button", { name: "Join workspace" }));
    await screen.findByText("You're in Harbor Labs");
    const cached = JSON.stringify([
      app.queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.queryKey),
      app.queryClient
        .getMutationCache()
        .getAll()
        .map((m) => m.state.variables),
    ]);
    expect(cached).not.toContain(TOKEN);
  });

  it("asks an unconfirmed account to confirm its email, then lets it join", async () => {
    previewAnswers();
    const state = signedIn(userProfile({ isVerified: false }));
    acceptAnswers(state);
    const user = userEvent.setup();
    renderApp(PATH);

    expect(
      await screen.findByRole("heading", { name: "Confirm your email to join" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send a new link" })).toBeVisible();
    expect(state.accepts).toBe(0);

    // Confirmed in another tab
    state.profile = userProfile({ isVerified: true });
    await user.click(screen.getByRole("button", { name: "I've confirmed it" }));
    await user.click(await screen.findByRole("button", { name: "Join workspace" }));
    expect(await screen.findByText("You're in Harbor Labs")).toBeInTheDocument();
  });

  it("asks for confirmation when the server says the email isn't confirmed", async () => {
    previewAnswers();
    const state = signedIn();
    acceptAnswers(state, () => problem(403, "EMAIL_NOT_VERIFIED"));
    const user = userEvent.setup();
    renderApp(PATH);

    await user.click(await screen.findByRole("button", { name: "Join workspace" }));
    expect(
      await screen.findByRole("heading", { name: "Confirm your email to join" }),
    ).toBeInTheDocument();
  });

  it("explains a different account, and switches account back to this invitation", async () => {
    previewAnswers();
    const state = signedIn();
    acceptAnswers(state, () => problem(403, "INVITATION_EMAIL_MISMATCH"));
    let logouts = 0;
    server.use(
      http.post("*/api/v1/auth/logout", () => {
        logouts += 1;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    const app = renderApp(PATH);

    await user.click(await screen.findByRole("button", { name: "Join workspace" }));
    expect(
      await screen.findByRole("heading", { name: "This invitation is for someone else" }),
    ).toBeInTheDocument();
    expect(screen.getByText("priya@harborlabs.dev")).toBeVisible();

    server.use(refreshFails(401, "REFRESH_TOKEN_REQUIRED"));
    await user.click(screen.getByRole("button", { name: "Sign out and use another account" }));
    expect(await screen.findByRole("heading", { name: "Sign in to Docket" })).toBeInTheDocument();
    expect(logouts).toBe(1);
    expect(app.location().search).toEqual({ returnTo: PATH });
  });

  it("says an invitation was already used", async () => {
    previewAnswers();
    const state = signedIn();
    acceptAnswers(state, () => problem(409, "INVITATION_ALREADY_USED"));
    const user = userEvent.setup();
    renderApp(PATH);

    await user.click(await screen.findByRole("button", { name: "Join workspace" }));
    expect(
      await screen.findByRole("heading", { name: "This invitation has already been used" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Continue to Docket" })).toHaveAttribute("href", "/");
  });

  it("says when the invitation expired between preview and join", async () => {
    previewAnswers();
    const state = signedIn();
    acceptAnswers(state, () => problem(400, "INVALID_INVITATION"));
    const user = userEvent.setup();
    renderApp(PATH);

    await user.click(await screen.findByRole("button", { name: "Join workspace" }));
    expect(
      await screen.findByRole("heading", { name: "This invitation can't be used" }),
    ).toBeInTheDocument();
  });

  it("shows an unexpected failure under the button and lets the user try again", async () => {
    previewAnswers();
    const state = signedIn();
    let failNext = true;
    acceptAnswers(state, () => {
      if (!failNext) {
        state.joined = true;
        return HttpResponse.json({
          status: "success",
          data: { tenantId: JOINED.id, tenantName: "Harbor Labs", role: "MEMBER" },
        });
      }
      failNext = false;
      return problem(422, "VALIDATION_ERROR", { correlationId: "corr-1" });
    });
    const user = userEvent.setup();
    renderApp(PATH);

    await user.click(await screen.findByRole("button", { name: "Join workspace" }));
    expect(await screen.findByRole("alert")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Join workspace" }));
    expect(await screen.findByText("You're in Harbor Labs")).toBeInTheDocument();
  });
});

it("an existing member joining again still lands in the workspace", async () => {
  previewAnswers();
  const state = signedIn();
  state.joined = true;
  acceptAnswers(state);
  const user = userEvent.setup();
  const app = renderApp(PATH);

  await user.click(await screen.findByRole("button", { name: "Join workspace" }));
  await waitFor(() => {
    expect(app.location().pathname).toBe(`/w/${JOINED.id}`);
  });
});
