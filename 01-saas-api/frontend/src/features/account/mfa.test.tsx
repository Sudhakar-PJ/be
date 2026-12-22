import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { problem } from "@/test/fixtures/problem";
import { userProfile } from "@/test/fixtures/user";
import { renderApp } from "@/test/render-app";

import {
  accountBackend,
  BACKUP_CODES,
  expectNotCached,
  FIRST_CODE,
  TOTP_SECRET,
} from "./test-backend";

type User = ReturnType<typeof userEvent.setup>;

const heading = (state: "On" | "Off") =>
  screen.findByRole("heading", { name: `Two-step verification ${state}` });

/** Escape is ignored; Done unlocks only after "I've saved them". */
async function acknowledgeCodes(user: User) {
  const dialog = await screen.findByRole("dialog", { name: "Save your backup codes" });
  const codes = within(within(dialog).getByRole("list", { name: "Backup codes" }));
  for (const code of BACKUP_CODES) expect(codes.getByText(code)).toBeVisible();
  await user.keyboard("{Escape}");
  expect(dialog).toBeVisible();
  const done = within(dialog).getByRole("button", { name: "Done" });
  expect(done).toBeDisabled();
  await user.click(within(dialog).getByLabelText(/I've saved them somewhere safe/));
  await user.click(done);
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
  });
}

describe("two-step verification", () => {
  it("turns on: password, key and code, then backup codes shown once", async () => {
    const state = accountBackend();
    state.refuse["mfa/setup"] = problem(401, "INVALID_CREDENTIALS");
    const user = userEvent.setup();
    const app = renderApp("/account/security");

    await heading("Off");
    await user.click(screen.getByRole("button", { name: "Set up two-step verification…" }));
    let dialog = within(
      await screen.findByRole("dialog", { name: "Turn on two-step verification" }),
    );
    await user.type(dialog.getByLabelText("Your password"), "wrong");
    await user.click(dialog.getByRole("button", { name: "Continue" }));
    // A wrong password stays in the dialog: no sign-out.
    expect(await dialog.findByText("That isn't your password")).toBeVisible();
    expect(app.session.getState().status).toBe("signed-in");

    state.refuse = {};
    await user.clear(dialog.getByLabelText("Your password"));
    await user.type(dialog.getByLabelText("Your password"), "right");
    await user.click(dialog.getByRole("button", { name: "Continue" }));

    dialog = within(
      await screen.findByRole("dialog", { name: "Add Docket to your authenticator app" }),
    );
    expect(dialog.getByLabelText("Setup key")).toHaveTextContent(
      "JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP",
    );
    expect(dialog.getByRole("link", { name: "Open in authenticator app" })).toHaveAttribute(
      "href",
      expect.stringMatching(/^otpauth:\/\/totp\//),
    );
    const qr = dialog.getByRole("img", { name: "QR code for your authenticator app" });
    expect(qr.querySelector("path")?.getAttribute("d")).toMatch(/^M\d+ \d+h1v1h-1z/);

    state.refuse["mfa/enable"] = problem(401, "INVALID_MFA_CODE");
    await user.click(dialog.getByLabelText("Code from the app"));
    await user.keyboard("111111");
    expect(await dialog.findByText(/That code didn't work/)).toBeVisible();
    expect(dialog.getByLabelText("Code from the app")).toHaveValue("");

    state.refuse = {};
    await user.click(dialog.getByLabelText("Code from the app"));
    await user.keyboard("123456");

    expect(await screen.findByText("Two-step verification turned on")).toBeVisible();
    await acknowledgeCodes(user);
    expect(await heading("On")).toBeVisible();
    expect(screen.getByRole("button", { name: "Turn off…" })).toBeVisible();

    expect(state.calls).toEqual([
      { path: "mfa/setup", body: { currentPassword: "wrong" } },
      { path: "mfa/setup", body: { currentPassword: "right" } },
      { path: "mfa/enable", body: { code: "111111", currentPassword: "right" } },
      { path: "mfa/enable", body: { code: "123456", currentPassword: "right" } },
      { path: "mfa/codes", body: { currentPassword: "right" } },
    ]);
    // The key, the codes and the password are in nothing cached.
    await waitFor(() => {
      expectNotCached(app, TOTP_SECRET, FIRST_CODE, "right");
    });
  });

  it("can be closed before it's on, dropping the key", async () => {
    accountBackend();
    const user = userEvent.setup();
    renderApp("/account/security");

    await user.click(await screen.findByRole("button", { name: "Set up two-step verification…" }));
    await user.type(await screen.findByLabelText("Your password"), "right");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByLabelText("Setup key");
    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(screen.queryByText(/JBSW/)).toBeNull();
    expect(screen.getByRole("button", { name: "Set up two-step verification…" })).toHaveFocus();
  });

  it("is on even when the backup codes fail, and offers to try again", async () => {
    const state = accountBackend();
    state.refuse["mfa/codes"] = problem(429, "RATE_LIMIT_EXCEEDED", {
      headers: { "Retry-After": "1" },
    });
    const user = userEvent.setup();
    renderApp("/account/security");

    await user.click(await screen.findByRole("button", { name: "Set up two-step verification…" }));
    await user.type(await screen.findByLabelText("Your password"), "right");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.click(await screen.findByLabelText("Code from the app"));
    await user.keyboard("123456");

    const dialog = within(
      await screen.findByRole("dialog", { name: "Two-step verification is on" }),
    );
    expect(await dialog.findByText(/backup codes couldn't be made/)).toBeVisible();
    state.refuse = {};
    await user.click(dialog.getByRole("button", { name: "Try again" }));
    await acknowledgeCodes(user);
    expect(await heading("On")).toBeVisible();
  });

  it("asks a single sign-on account to sign in again when the API wants it", async () => {
    const state = accountBackend({ me: userProfile({ hasPassword: false }) });
    state.refuse["mfa/setup"] = problem(403, "REAUTH_REQUIRED");
    const user = userEvent.setup();
    renderApp("/account/security");

    await user.click(await screen.findByRole("button", { name: "Set up two-step verification…" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.queryByLabelText("Your password")).toBeNull();
    await user.click(dialog.getByRole("button", { name: "Continue" }));
    expect(await dialog.findByText(/sign in again first/)).toBeVisible();
    expect(dialog.getByRole("button", { name: "Sign in again" })).toBeVisible();
    expect(state.calls).toEqual([{ path: "mfa/setup", body: {} }]);
  });

  it("makes new backup codes after the password", async () => {
    const state = accountBackend({ me: userProfile({ mfaEnabled: true }) });
    const user = userEvent.setup();
    const app = renderApp("/account/security");

    await heading("On");
    await user.click(screen.getByRole("button", { name: "Get new backup codes…" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Get new backup codes?" }));
    expect(dialog.getByText(/current backup codes stop working/)).toBeVisible();
    await user.type(dialog.getByLabelText("Your password"), "right");
    await user.click(dialog.getByRole("button", { name: "Get new codes" }));

    await acknowledgeCodes(user);
    expect(screen.getByRole("button", { name: "Get new backup codes…" })).toHaveFocus();
    expect(state.calls).toEqual([{ path: "mfa/codes", body: { currentPassword: "right" } }]);
    await waitFor(() => {
      expectNotCached(app, FIRST_CODE, "right");
    });
  });

  it("turns off with the password and a code", async () => {
    const state = accountBackend({ me: userProfile({ mfaEnabled: true }) });
    state.refuse["mfa/disable"] = problem(401, "MFA_CODE_REPLAYED");
    const user = userEvent.setup();
    renderApp("/account/security");

    await user.click(await screen.findByRole("button", { name: "Turn off…" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Turn off two-step verification?" }),
    );
    await user.click(dialog.getByRole("button", { name: "Turn off" }));
    expect(await dialog.findByText("Enter your password")).toBeVisible();
    expect(dialog.getByText("Enter the 6-digit code from your app")).toBeVisible();

    await user.type(dialog.getByLabelText("Your password"), "right");
    await user.click(dialog.getByLabelText("Code from the app"));
    await user.keyboard("123456");
    await user.click(dialog.getByRole("button", { name: "Turn off" }));
    expect(await dialog.findByText(/already used/)).toBeVisible();

    state.refuse = {};
    await user.click(dialog.getByLabelText("Code from the app"));
    await user.keyboard("654321");
    await user.click(dialog.getByRole("button", { name: "Turn off" }));

    expect(await screen.findByText("Two-step verification turned off")).toBeVisible();
    expect(await heading("Off")).toBeVisible();
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Two-step verification Off" })).toHaveFocus();
    });
    expect(state.calls.at(-1)).toEqual({
      path: "mfa/disable",
      body: { password: "right", code: "654321" },
    });
  });

  it("lets single sign-on accounts turn it off with just a code", async () => {
    const state = accountBackend({ me: userProfile({ hasPassword: false, mfaEnabled: true }) });
    const user = userEvent.setup();
    renderApp("/account/security");

    await heading("On");
    expect(screen.queryByText(/Contact support/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Turn off…" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Turn off two-step verification?" }),
    );
    expect(dialog.getByText(/won't ask for a code any more/)).toBeVisible();
    expect(dialog.queryByLabelText("Your password")).toBeNull();
    await user.click(dialog.getByLabelText("Code from the app"));
    await user.keyboard("654321");
    await user.click(dialog.getByRole("button", { name: "Turn off" }));

    expect(await screen.findByText("Two-step verification turned off")).toBeVisible();
    expect(await heading("Off")).toBeVisible();
    expect(state.calls).toEqual([{ path: "mfa/disable", body: { code: "654321" } }]);
  });

  it("asks single sign-on accounts to sign in again when their sign-in is too old", async () => {
    const state = accountBackend({ me: userProfile({ hasPassword: false, mfaEnabled: true }) });
    state.refuse["mfa/disable"] = problem(403, "REAUTH_REQUIRED");
    const user = userEvent.setup();
    renderApp("/account/security");

    await user.click(await screen.findByRole("button", { name: "Turn off…" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Turn off two-step verification?" }),
    );
    await user.click(dialog.getByLabelText("Code from the app"));
    await user.keyboard("654321");
    await user.click(dialog.getByRole("button", { name: "Turn off" }));

    expect(
      await dialog.findByText(/sign in again first, then turn off two-step verification/),
    ).toBeVisible();
    expect(dialog.getByRole("button", { name: "Sign in again" })).toBeVisible();
    expect(dialog.queryByLabelText("Code from the app")).toBeNull();
    expect(state.calls).toEqual([{ path: "mfa/disable", body: { code: "654321" } }]);
  });

  it("says how many backup codes are left", async () => {
    accountBackend({ me: userProfile({ mfaEnabled: true, backupCodesRemaining: 7 }) });
    renderApp("/account/security");

    await heading("On");
    expect(screen.getByText("7 backup codes left.")).toBeVisible();
    expect(screen.queryByText(/Get new ones/)).toBeNull();
  });

  it.each([
    [2, "2 backup codes left."],
    [1, "1 backup code left."],
    [0, "No backup codes left."],
  ])("nudges to make new codes when %i are left", async (count, text) => {
    accountBackend({ me: userProfile({ mfaEnabled: true, backupCodesRemaining: count }) });
    renderApp("/account/security");

    await heading("On");
    expect(screen.getByText(text, { exact: false })).toHaveTextContent(
      `${text} Get new ones so you can still sign in if you lose your phone.`,
    );
  });

  it("counts the new codes once they're made", async () => {
    accountBackend({ me: userProfile({ mfaEnabled: true, backupCodesRemaining: 1 }) });
    const user = userEvent.setup();
    renderApp("/account/security");

    await heading("On");
    expect(screen.getByText(/1 backup code left/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Get new backup codes…" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Get new backup codes?" }));
    await user.type(dialog.getByLabelText("Your password"), "right");
    await user.click(dialog.getByRole("button", { name: "Get new codes" }));
    await acknowledgeCodes(user);

    expect(
      await screen.findByText(`${String(BACKUP_CODES.length)} backup codes left.`),
    ).toBeVisible();
  });

  it("shows no count while two-step verification is off", async () => {
    accountBackend();
    renderApp("/account/security");

    await heading("Off");
    expect(screen.queryByText(/backup codes? left/)).toBeNull();
  });
});
