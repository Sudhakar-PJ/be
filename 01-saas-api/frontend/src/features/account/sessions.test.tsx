import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { problem } from "@/test/fixtures/problem";
import { renderApp } from "@/test/render-app";

import { accountBackend, accountSession } from "./test-backend";

const FIREFOX_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:133.0) Gecko/20100101 Firefox/133.0";

describe("sessions", () => {
  it("lists sessions with this browser first, and has no sign-out for it", async () => {
    const other = accountSession({ userAgent: FIREFOX_MAC, ipAddress: "198.51.100.4" });
    const current = accountSession({ current: true });
    accountBackend({ sessions: [other, current] });
    const user = userEvent.setup();
    const app = renderApp("/account/profile");

    await user.click(await screen.findByRole("link", { name: "Security" }));
    await waitFor(() => {
      expect(app.location().pathname).toBe("/account/security");
    });
    const list = await screen.findByRole("list", { name: "Sessions" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    const [first, second] = rows as [HTMLElement, HTMLElement];
    expect(within(first).getByText("Chrome on Windows")).toBeVisible();
    expect(within(first).getByText("This browser")).toBeVisible();
    expect(within(first).queryByRole("button")).toBeNull();
    expect(within(second).getByText("Firefox on macOS")).toBeVisible();
    expect(
      within(second).getByRole("button", { name: "Sign out Firefox on macOS, 198.51.100.4" }),
    ).toBeVisible();
    expect(document.title).toBe("Security · Docket");
    // The API denies a signed-out device's access token at once: no delay to warn about.
    expect(screen.getByText(/A device you sign out loses access straight away/)).toBeVisible();
    expect(screen.queryByText(/15 minutes/)).toBeNull();
  });

  it("signs out one session, and says so when it had already ended", async () => {
    const gone = accountSession({ userAgent: FIREFOX_MAC, ipAddress: "198.51.100.4" });
    const stale = accountSession({ userAgent: null, deviceName: null, ipAddress: null });
    const state = accountBackend({
      sessions: [accountSession({ current: true }), gone, stale],
    });
    state.refuse[`sessions/${stale.id}`] = problem(404, "SESSION_NOT_FOUND");
    const user = userEvent.setup();
    renderApp("/account/security");

    await user.click(
      await screen.findByRole("button", { name: "Sign out Firefox on macOS, 198.51.100.4" }),
    );
    expect(await screen.findByText("Firefox on macOS signed out")).toBeVisible();
    await waitFor(() => {
      expect(screen.queryByText("Firefox on macOS")).toBeNull();
    });
    expect(screen.getByRole("heading", { name: "Where you're signed in" })).toHaveFocus();

    // Its id changed (it refreshed), or it ended: the list catches up, no error.
    await user.click(screen.getByRole("button", { name: "Sign out Unknown device" }));
    expect(await screen.findByText("Unknown device was already signed out")).toBeVisible();
    expect(state.calls.map((c) => c.path)).toEqual([`sessions/${gone.id}`, `sessions/${stale.id}`]);
  });

  it("signs out everywhere else after confirming, keeping this browser", async () => {
    const state = accountBackend({
      sessions: [
        accountSession({ current: true }),
        accountSession({ userAgent: FIREFOX_MAC }),
        accountSession(),
      ],
    });
    const user = userEvent.setup();
    const app = renderApp("/account/security");

    await user.click(await screen.findByRole("button", { name: "Sign out everywhere else…" }));
    const dialog = within(
      await screen.findByRole("alertdialog", { name: "Sign out everywhere else?" }),
    );
    expect(dialog.getByText(/2 other sessions will need to sign in again/)).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "Sign out other sessions" }));

    expect(await screen.findByText("Signed out 2 other sessions")).toBeVisible();
    await waitFor(() => {
      expect(
        within(screen.getByRole("list", { name: "Sessions" })).getAllByRole("listitem"),
      ).toHaveLength(1);
    });
    expect(screen.queryByRole("button", { name: "Sign out everywhere else…" })).toBeNull();
    expect(state.calls.map((c) => c.path)).toEqual(["sessions/other"]);
    expect(app.session.getState().status).toBe("signed-in");
  });

  it("keeps a failed sign-out-others in the dialog", async () => {
    const state = accountBackend({
      sessions: [accountSession({ current: true }), accountSession()],
    });
    state.refuse["sessions/other"] = problem(503, "SERVICE_UNAVAILABLE");
    const user = userEvent.setup();
    renderApp("/account/security");

    await user.click(await screen.findByRole("button", { name: "Sign out everywhere else…" }));
    const dialog = within(await screen.findByRole("alertdialog"));
    await user.click(dialog.getByRole("button", { name: "Sign out other sessions" }));
    expect(await dialog.findByRole("alert")).toBeVisible();
    expect(screen.getByRole("alertdialog")).toBeVisible();
  });
});
