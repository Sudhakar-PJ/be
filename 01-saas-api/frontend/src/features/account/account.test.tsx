import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import type { SecurityEvent, UserProfile } from "@/lib/api/responses";
import { makeJwt } from "@/test/fixtures/jwt";
import { problem } from "@/test/fixtures/problem";
import { userProfile } from "@/test/fixtures/user";
import { workspaceRow } from "@/test/fixtures/workspace";
import { tokenResponse } from "@/test/handlers/auth";
import { renderApp } from "@/test/render-app";
import { server } from "@/test/server";

import { describeDevice } from "./describe";

const CHROME_WIN =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

interface Call {
  path: string;
  body?: unknown;
}
interface Backend {
  me: UserProfile;
  calls: Call[];
  refuse?: Record<string, Response | undefined>;
}

function backend({
  me = userProfile(),
  events = [] as SecurityEvent[][],
  workspaces = [workspaceRow()],
} = {}): Backend {
  const state: Backend = { me, calls: [] };
  const ok = (data: unknown) => HttpResponse.json({ status: "success", data });
  const record = async (request: Request, path: string) => {
    const body: unknown = await request
      .clone()
      .json()
      .catch(() => undefined);
    state.calls.push({ path, body });
    return state.refuse?.[path];
  };
  server.use(
    http.post("*/api/v1/auth/refresh", () => tokenResponse(makeJwt())),
    http.post("*/api/v1/auth/logout", async ({ request }) => {
      await record(request, "logout");
      return new HttpResponse(null, { status: 204 });
    }),
    http.get("*/api/v1/users/me", () => ok({ user: state.me })),
    http.get("*/api/v1/tenants", () => ok({ tenants: workspaces })),
    http.patch("*/api/v1/users/me", async ({ request }) => {
      const refused = await record(request, "me");
      if (refused) return refused;
      state.me = { ...state.me, ...((await request.json()) as Partial<UserProfile>) };
      return ok({ user: state.me });
    }),
    http.post("*/api/v1/users/me/change-password", async ({ request }) => {
      const refused = await record(request, "change-password");
      return refused ?? ok({ accessToken: "token-after-password-change" });
    }),
    http.post("*/api/v1/users/me/anonymize", async ({ request }) => {
      const refused = await record(request, "anonymize");
      return refused ?? ok({});
    }),
    http.get("*/api/v1/users/me/security-events", ({ request }) => {
      const cursor = new URL(request.url).searchParams.get("cursor");
      const index = cursor ? Number(cursor) : 0;
      return ok({
        events: events[index] ?? [],
        pageInfo: {
          hasNextPage: index + 1 < events.length,
          endCursor: index + 1 < events.length ? String(index + 1) : null,
        },
      });
    }),
  );
  return state;
}

let serial = 0;
function event(eventType: string, overrides: Partial<SecurityEvent> = {}): SecurityEvent {
  return {
    id: `0190c7e0-0000-7000-e000-${String(++serial).padStart(12, "0")}`,
    eventType,
    ipAddress: "203.0.113.7",
    userAgent: CHROME_WIN,
    metadata: {},
    createdAt: "2026-12-20T09:30:00.000Z",
    ...overrides,
  };
}

describe("describeDevice", () => {
  it("names the browser and system", () => {
    expect(describeDevice(CHROME_WIN)).toBe("Chrome on Windows");
    expect(
      describeDevice(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
      ),
    ).toBe("Safari on iOS");
    expect(describeDevice("curl/8.5.0")).toBeNull();
    expect(describeDevice(null)).toBeNull();
  });
});

describe("account", () => {
  it("takes the profile from the page load's refresh, with no request of its own", async () => {
    backend();
    let meRequests = 0;
    const profile = userProfile({ fullName: "From The Refresh" });
    server.use(
      http.post("*/api/v1/auth/refresh", () =>
        HttpResponse.json({ status: "success", data: { accessToken: makeJwt(), user: profile } }),
      ),
      http.get("*/api/v1/users/me", () => {
        meRequests += 1;
        return HttpResponse.json({ status: "success", data: { user: profile } });
      }),
    );
    renderApp("/account");

    expect(await screen.findByLabelText("Name")).toHaveValue("From The Refresh");
    expect(meRequests).toBe(0);
  });

  it("opens from the user menu and saves the name", async () => {
    const state = backend();
    const user = userEvent.setup();
    const app = renderApp("/");

    await user.click(await screen.findByRole("button", { name: /Priya Raman/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Your account" }));
    await waitFor(() => {
      expect(app.location().pathname).toBe("/account/profile");
    });
    const name = await screen.findByLabelText("Name");
    // Signed-in pages name the tab "<page> · Docket".
    expect(document.title).toBe("Profile · Docket");
    expect(screen.getByLabelText("Email")).toHaveAttribute("readonly");
    await user.clear(name);
    await user.type(name, "  Priya R. ");
    await user.click(screen.getByRole("button", { name: "Save name" }));

    expect(await screen.findByText("Name saved")).toBeVisible();
    expect(state.calls).toEqual([{ path: "me", body: { fullName: "Priya R." } }]);
    // The sidebar's name comes from the same cache.
    expect(screen.getByRole("button", { name: /Priya R\./ })).toBeVisible();
  });

  it("keeps a wrong current password in the form, without signing out", async () => {
    const state = backend();
    state.refuse = { "change-password": problem(401, "INVALID_CREDENTIALS") };
    const user = userEvent.setup();
    const app = renderApp("/account/security");

    await user.type(await screen.findByLabelText("Current password"), "wrong-one");
    await user.type(screen.getByLabelText("New password"), "a-new-password");
    await user.click(screen.getByRole("button", { name: "Change password" }));

    expect(await screen.findByText("That isn't your current password")).toBeVisible();
    expect(screen.getByLabelText("Current password")).toHaveFocus();
    expect(app.location().pathname).toBe("/account/security");
    expect(state.calls.map((c) => c.path)).toEqual(["change-password"]);
  });

  it("changes the password and stays signed in with the new session", async () => {
    const state = backend();
    const user = userEvent.setup();
    const app = renderApp("/account/security");

    await user.type(await screen.findByLabelText("Current password"), "old-password");
    await user.type(screen.getByLabelText("New password"), "old-password");
    await user.click(screen.getByRole("button", { name: "Change password" }));
    expect(
      await screen.findByText("Choose a password different from the current one"),
    ).toBeVisible();

    await user.clear(screen.getByLabelText("New password"));
    await user.type(screen.getByLabelText("New password"), "a-new-password");
    await user.click(screen.getByRole("button", { name: "Change password" }));

    expect(
      await screen.findByText("Password changed. Your other devices were signed out."),
    ).toBeVisible();
    expect(app.location().pathname).toBe("/account/security");
    expect(app.session.getAccessToken()).toBe("token-after-password-change");
    expect(screen.getByLabelText("Current password")).toHaveValue("");
    expect(state.calls).toEqual([
      {
        path: "change-password",
        body: { currentPassword: "old-password", newPassword: "a-new-password" },
      },
    ]);
  });

  it("has no password form for single sign-on accounts", async () => {
    backend({ me: userProfile({ hasPassword: false }) });
    renderApp("/account/security");
    expect(await screen.findByText(/no Docket password to change/)).toBeVisible();
    expect(screen.queryByLabelText("Current password")).toBeNull();
  });

  it("lists security events in words, page by page", async () => {
    backend({
      events: [
        [event("auth.login_succeeded"), event("auth.login_failed", { userAgent: null })],
        [event("auth.signup", { ipAddress: null })],
      ],
    });
    const user = userEvent.setup();
    renderApp("/account/activity");

    const log = within(await screen.findByRole("list", { name: "Security log" }));
    expect(log.getByText("Signed in")).toBeVisible();
    expect(log.getAllByText("Chrome on Windows · 203.0.113.7")).toHaveLength(1);
    expect(log.getByText("Sign-in failed: wrong password")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Load older" }));
    expect(await log.findByText("Account created")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Load older" })).toBeNull();
  });
});

describe("delete account", () => {
  async function openDialog(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole("button", { name: "Delete account…" }));
    return within(await screen.findByRole("alertdialog", { name: "Delete your account?" }));
  }

  it("asks for the email and password, keeps a wrong password in the dialog, then deletes", async () => {
    const state = backend();
    state.refuse = { anonymize: problem(401, "INVALID_CREDENTIALS") };
    const user = userEvent.setup();
    const app = renderApp("/account/profile");

    const dialog = await openDialog(user);
    const confirm = dialog.getByRole("button", { name: "Delete account" });
    await user.type(dialog.getByLabelText("Your email"), "PRIYA@harborlabs.dev");
    expect(confirm).toBeDisabled();
    await user.type(dialog.getByLabelText("Password"), "wrong");
    await user.click(confirm);
    expect(await dialog.findByText("That isn't your password.")).toBeVisible();
    expect(app.location().pathname).toBe("/account/profile");

    state.refuse = {};
    await user.clear(dialog.getByLabelText("Password"));
    await user.type(dialog.getByLabelText("Password"), "right");
    await user.click(confirm);

    expect(await screen.findByText("Your account was deleted")).toBeVisible();
    expect(app.location().pathname).toBe("/login");
    expect(state.calls).toEqual([
      { path: "anonymize", body: { currentPassword: "wrong" } },
      { path: "anonymize", body: { currentPassword: "right" } },
      { path: "logout", body: undefined },
    ]);
  });

  it("says which workspaces need another owner first", async () => {
    const owned = workspaceRow({ name: "Harbor Labs", role: "OWNER" });
    const member = workspaceRow({
      id: "0190c7e0-0000-7000-8000-0000000000w2",
      name: "Side project",
      role: "MEMBER",
    });
    const state = backend({ workspaces: [owned, member] });
    state.refuse = { anonymize: problem(409, "SOLE_OWNER_CANNOT_ANONYMIZE") };
    const user = userEvent.setup();
    renderApp("/account/profile");

    const dialog = await openDialog(user);
    await user.type(dialog.getByLabelText("Your email"), "priya@harborlabs.dev");
    await user.type(dialog.getByLabelText("Password"), "right");
    await user.click(dialog.getByRole("button", { name: "Delete account" }));

    expect(await dialog.findByText(/only owner of a workspace/)).toBeVisible();
    expect(dialog.getByRole("link", { name: "Harbor Labs" })).toHaveAttribute(
      "href",
      `/w/${owned.id}/settings/members`,
    );
    expect(dialog.queryByRole("link", { name: "Side project" })).toBeNull();
    expect(dialog.queryByRole("button", { name: "Delete account" })).toBeNull();
    // Said in the dialog only: no error toast as well.
    expect(screen.queryByText("SOLE_OWNER_CANNOT_ANONYMIZE")).toBeNull();
  });

  it("sends no password for single sign-on accounts, and asks for a fresh sign-in", async () => {
    const state = backend({ me: userProfile({ hasPassword: false }) });
    state.refuse = { anonymize: problem(403, "REAUTH_REQUIRED") };
    const user = userEvent.setup();
    renderApp("/account/profile");

    const dialog = await openDialog(user);
    expect(dialog.queryByLabelText("Password")).toBeNull();
    await user.type(dialog.getByLabelText("Your email"), "priya@harborlabs.dev");
    await user.click(dialog.getByRole("button", { name: "Delete account" }));

    expect(await dialog.findByText(/sign in again first/)).toBeVisible();
    expect(dialog.getByRole("button", { name: "Sign in again" })).toBeVisible();
    expect(state.calls[0]).toEqual({ path: "anonymize", body: {} });
  });
});
