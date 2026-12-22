import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { problem } from "@/test/fixtures/problem";
import { userProfile } from "@/test/fixtures/user";
import { refreshFails } from "@/test/handlers/auth";
import { renderApp } from "@/test/render-app";
import { server } from "@/test/server";

import { accountBackend, expectNotCached } from "./test-backend";

type User = ReturnType<typeof userEvent.setup>;

async function openDialog(user: User) {
  await user.click(await screen.findByRole("button", { name: "Change email…" }));
  return within(await screen.findByRole("dialog", { name: "Change your email" }));
}

describe("email change", () => {
  it("puts refusals on their fields, then shows the address waiting for confirmation", async () => {
    const state = accountBackend();
    state.refuse.email = problem(409, "EMAIL_ALREADY_IN_USE");
    const user = userEvent.setup();
    const app = renderApp("/account/profile");

    const dialog = await openDialog(user);
    await user.click(dialog.getByRole("button", { name: "Send confirmation link" }));
    expect(await dialog.findByText("Enter your new email address")).toBeVisible();
    expect(dialog.getByText("Enter your password")).toBeVisible();

    await user.type(dialog.getByLabelText("New email"), "taken@example.com");
    await user.type(dialog.getByLabelText("Your password"), "right");
    await user.click(dialog.getByRole("button", { name: "Send confirmation link" }));
    expect(await dialog.findByText("Another account uses that address")).toBeVisible();
    expect(dialog.getByLabelText("New email")).toHaveFocus();

    state.refuse.email = problem(401, "INVALID_CREDENTIALS");
    await user.clear(dialog.getByLabelText("New email"));
    await user.type(dialog.getByLabelText("New email"), "priya.raman@example.com");
    await user.click(dialog.getByRole("button", { name: "Send confirmation link" }));
    expect(await dialog.findByText("That isn't your password")).toBeVisible();
    expect(app.session.getState().status).toBe("signed-in");

    state.refuse = {};
    await user.click(dialog.getByRole("button", { name: "Send confirmation link" }));

    expect(
      await screen.findByText("Check priya.raman@example.com for a link to confirm it"),
    ).toBeVisible();
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(screen.getByLabelText("Email")).toHaveValue("priya@harborlabs.dev");
    expect(screen.getByText(/Waiting for you to confirm/)).toHaveTextContent(
      "Waiting for you to confirm priya.raman@example.com",
    );
    expect(screen.getByRole("button", { name: "Change email…" })).toHaveFocus();
    expect(state.calls.at(-1)).toEqual({
      path: "email",
      body: { newEmail: "priya.raman@example.com", currentPassword: "right" },
    });
    await waitFor(() => {
      expectNotCached(app, '"right"');
    });
  });

  it("sends no password for single sign-on accounts, and asks for a fresh sign-in", async () => {
    const state = accountBackend({ me: userProfile({ hasPassword: false }) });
    state.refuse.email = problem(403, "REAUTH_REQUIRED");
    const user = userEvent.setup();
    renderApp("/account/profile");

    const dialog = await openDialog(user);
    expect(dialog.queryByLabelText("Your password")).toBeNull();
    await user.type(dialog.getByLabelText("New email"), "priya@new.example");
    await user.click(dialog.getByRole("button", { name: "Send confirmation link" }));

    expect(await dialog.findByText(/sign in again first, then change your email/)).toBeVisible();
    expect(state.calls).toEqual([{ path: "email", body: { newEmail: "priya@new.example" } }]);
  });
  it("shows a change waiting for confirmation from the profile, after a reload too", async () => {
    accountBackend({ me: userProfile({ pendingEmail: "priya.raman@example.com" }) });
    renderApp("/account/profile");

    expect(await screen.findByText(/Waiting for you to confirm/)).toHaveTextContent(
      "Waiting for you to confirm priya.raman@example.com",
    );
    expect(screen.getByLabelText("Email")).toHaveValue("priya@harborlabs.dev");
  });

  it("drops the note once the profile no longer has a pending address", async () => {
    const state = accountBackend({ me: userProfile({ pendingEmail: "priya.raman@example.com" }) });
    const app = renderApp("/account/profile");
    expect(await screen.findByText(/Waiting for you to confirm/)).toBeVisible();

    // Confirmed from another device: the next profile fetch has the new address.
    state.me = { ...state.me, email: "priya.raman@example.com", pendingEmail: null };
    await app.queryClient.invalidateQueries({ queryKey: ["me"], exact: true });

    await waitFor(() => {
      expect(screen.getByLabelText("Email")).toHaveValue("priya.raman@example.com");
    });
    expect(screen.queryByText(/Waiting for you to confirm/)).toBeNull();
  });
});

describe("confirm email change page", () => {
  it("confirms while signed in, takes a new token at once, and drops the token from the URL", async () => {
    const state = accountBackend();
    const app = renderApp("/confirm-email-change?token=raw-link-token");

    expect(await screen.findByRole("heading", { name: "Email changed" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Continue to Docket" })).toBeVisible();
    expect(app.location().search).toEqual({});
    expect(state.calls).toEqual([{ path: "email/confirm", body: { token: "raw-link-token" } }]);
    // One refresh at page load, one after the change (every old access token was retired).
    expect(state.refreshes).toBe(2);
    expect(app.session.getState().status).toBe("signed-in");
  });

  it("confirms while signed out and points to sign-in", async () => {
    const state = accountBackend();
    server.use(refreshFails(401, "REFRESH_TOKEN_REQUIRED"));
    renderApp("/confirm-email-change?token=raw-link-token");

    expect(await screen.findByRole("heading", { name: "Email changed" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
    expect(state.calls).toEqual([{ path: "email/confirm", body: { token: "raw-link-token" } }]);
  });

  it.each([
    ["INVALID_EMAIL_CHANGE_TOKEN", 400, "This link can't be used"],
    ["EMAIL_ALREADY_IN_USE", 409, "That address is taken now"],
  ])("explains %s", async (code, status, title) => {
    accountBackend();
    server.use(http.post("*/api/v1/auth/email-change/confirm", () => problem(status, code)));
    renderApp("/confirm-email-change?token=raw-link-token");

    expect(await screen.findByRole("heading", { name: title })).toBeVisible();
    expect(screen.getByRole("link", { name: "Go to your account" })).toHaveAttribute(
      "href",
      "/account/profile",
    );
  });

  it("says the link is unusable without a token, and sends nothing", async () => {
    let sent = 0;
    accountBackend();
    server.use(
      http.post("*/api/v1/auth/email-change/confirm", () => {
        sent += 1;
        return HttpResponse.json({ status: "success" });
      }),
    );
    renderApp("/confirm-email-change");

    expect(await screen.findByRole("heading", { name: "This link can't be used" })).toBeVisible();
    expect(sent).toBe(0);
  });
});
