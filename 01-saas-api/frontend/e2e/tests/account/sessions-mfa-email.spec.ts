import { request, type APIRequestContext } from "@playwright/test";

import { createWorkspace, newAccount, signUp, type Account } from "../../support/api";
import { emailedLink } from "../../support/mail";
import { clientIpHeader, expect, test } from "../../support/test";
import { totp } from "../../support/totp";
import { signInThroughUi } from "../../support/ui";
import { AUTH_MS, BASE_URL, LOCAL_STACK, requireWrites } from "../../support/writes";

interface Device {
  api: APIRequestContext;
  accessToken: string;
}

/** Another device: its own cookie jar, signed in through the API. */
async function otherDevice(user: Account): Promise<Device> {
  const api = await request.newContext({
    baseURL: BASE_URL,
    extraHTTPHeaders: { ...clientIpHeader(user.email), "User-Agent": "E2E other device" },
  });
  const login = await api.post("/api/v1/auth/login", {
    data: { email: user.email, password: user.password },
  });
  expect(login.status(), await login.text()).toBe(200);
  const { data } = (await login.json()) as { data: { accessToken: string } };
  return { api, accessToken: data.accessToken };
}

/** Whether the device's refresh cookie still gets a session. */
async function stillSignedIn({ api }: Device): Promise<boolean> {
  return (await api.post("/api/v1/auth/refresh")).ok();
}

/** Whether the device's access token still works (signing out denies it at once). */
async function accessStillWorks({ api, accessToken }: Device): Promise<boolean> {
  return (
    await api.get("/api/v1/users/me", { headers: { Authorization: `Bearer ${accessToken}` } })
  ).ok();
}

test.describe("Account: sessions, two-step verification, email", () => {
  requireWrites();

  test("sessions", async ({ page }, testInfo) => {
    const user = newAccount("sessions", testInfo.workerIndex);
    await signUp(user);
    await createWorkspace(user, "Harbor Labs");
    await signInThroughUi(page, user, "Harbor Labs");
    const first = await otherDevice(user);
    const second = await otherDevice(user);

    // 1. This browser is first and marked; the others can be signed out. The sign-up helper
    //    may leave a session of its own, so count from what's listed (at least the two devices).
    await page.goto("/account/security");
    const list = page.getByRole("list", { name: "Sessions" });
    await expect(list.getByRole("listitem").first()).toContainText("This browser");
    await expect.poll(() => list.getByRole("listitem").count()).toBeGreaterThanOrEqual(3);
    const listed = await list.getByRole("listitem").count();

    // 2. Sign out one.
    await list
      .getByRole("button", { name: /^Sign out/ })
      .first()
      .click();
    await expect(page.getByText(/signed out$/)).toBeVisible();
    await expect(list.getByRole("listitem")).toHaveCount(listed - 1);

    // 3. Everywhere else: this browser stays signed in, the other devices don't.
    await page.getByRole("button", { name: "Sign out everywhere else…" }).click();
    await page.getByRole("button", { name: "Sign out other sessions" }).click();
    await expect(page.getByText(`Signed out ${String(listed - 2)} other session`)).toBeVisible();
    await expect(list.getByRole("listitem")).toHaveCount(1);
    expect(await stillSignedIn(first)).toBe(false);
    expect(await stillSignedIn(second)).toBe(false);
    expect(await accessStillWorks(first)).toBe(false);
    expect(await accessStillWorks(second)).toBe(false);
    await page.reload();
    await expect(list.getByRole("listitem")).toHaveCount(1);
  });

  test("two-step verification", async ({ page }, testInfo) => {
    const user = newAccount("mfa", testInfo.workerIndex);
    await signUp(user);
    await createWorkspace(user, "Harbor Labs");
    await signInThroughUi(page, user, "Harbor Labs");

    // 1. Turn on: password, the key into "the app", its code.
    await page.goto("/account/security");
    await page.getByRole("button", { name: "Set up two-step verification…" }).click();
    await page.getByLabel("Your password").fill(user.password);
    await page.getByRole("button", { name: "Continue" }).click();
    const secret = (await page.getByLabel("Setup key").innerText()).replace(/\s/g, "");
    await page.getByLabel("Code from the app").fill(totp(secret));

    // 2. Backup codes, once: Escape doesn't close them, Done needs the box ticked.
    const codes = page.getByRole("dialog", { name: "Save your backup codes" });
    await expect(
      codes.getByRole("list", { name: "Backup codes" }).getByRole("listitem"),
    ).toHaveCount(10);
    await page.keyboard.press("Escape");
    await expect(codes).toBeVisible();
    await codes.getByLabel(/I've saved them/).check();
    await codes.getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("heading", { name: "Two-step verification On" })).toBeVisible();
    await expect(page.getByText("10 backup codes left.")).toBeVisible();

    // 3. Signing in now asks for a code.
    const api = await request.newContext({
      baseURL: BASE_URL,
      extraHTTPHeaders: clientIpHeader(user.email),
    });
    const login = await api.post("/api/v1/auth/login", {
      data: { email: user.email, password: user.password },
    });
    expect(((await login.json()) as { data: { mfaRequired?: boolean } }).data.mfaRequired).toBe(
      true,
    );

    // 4. Turn off with the password and the next code (the last one can't be used twice).
    await page.getByRole("button", { name: "Turn off…" }).click();
    await page.getByLabel("Your password").fill(user.password);
    await page.getByLabel("Code from the app").fill(totp(secret, Date.now() + 30_000));
    await page.getByRole("button", { name: "Turn off", exact: true }).click();
    await expect(page.getByText("Two-step verification turned off")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Two-step verification Off" })).toBeVisible();
  });

  test("email change", async ({ page }, testInfo) => {
    test.skip(!LOCAL_STACK, "Reads emails from the mail catcher: run with npm run e2e:stack");
    const user = newAccount("email", testInfo.workerIndex);
    const newEmail = user.email.replace("@", "+new@");
    await signUp(user);
    await createWorkspace(user, "Harbor Labs");
    await signInThroughUi(page, user, "Harbor Labs");

    // 1. Ask for the change: nothing changes until the link is used.
    await page.goto("/account/profile");
    await page.getByRole("button", { name: "Change email…" }).click();
    await page.getByLabel("New email").fill(newEmail);
    await page.getByLabel("Your password").fill(user.password);
    await page.getByRole("button", { name: "Send confirmation link" }).click();
    await expect(page.getByText(`Waiting for you to confirm ${newEmail}`)).toBeVisible();
    await expect(page.getByLabel("Email", { exact: true })).toHaveValue(user.email);
    // The profile carries it: still there after a reload.
    await page.reload();
    await expect(page.getByText(`Waiting for you to confirm ${newEmail}`)).toBeVisible();

    // 2. The link, in the same browser: changed, and still signed in.
    await page.goto(await emailedLink(newEmail, "/confirm-email-change"));
    await expect(page.getByRole("heading", { name: "Email changed" })).toBeVisible({
      timeout: AUTH_MS,
    });
    await expect(page).not.toHaveURL(/token=/);
    await page.getByRole("link", { name: "Continue to Docket" }).click();
    await page.goto("/account/profile");
    await expect(page.getByLabel("Email", { exact: true })).toHaveValue(newEmail);
  });
});
