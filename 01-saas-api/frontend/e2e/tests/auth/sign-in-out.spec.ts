import { expect, test } from "../../support/test";

import { newAccount, signUp } from "../../support/api";
import { AUTH_MS, requireWrites } from "../../support/writes";

test.describe("Sign in and out", () => {
  requireWrites();

  test("sign in, survive a reload, sign out", async ({ page }, testInfo) => {
    const account = newAccount("signin", testInfo.workerIndex);
    await signUp(account);

    // 1. Open an app page signed out, and sign in from the login page it sends you to
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Sign in to Docket" })).toBeVisible();
    await page.getByLabel("Email", { exact: true }).fill(account.email);
    await page.getByLabel("Password", { exact: true }).fill(account.password);
    await page.getByRole("button", { name: "Sign in" }).click();

    // 2. Signed in: the app shell, with the unverified-email banner
    await expect(page.getByRole("heading", { name: "Welcome" })).toBeVisible({ timeout: AUTH_MS });
    await expect(page.getByText("Confirm your email address.")).toBeVisible();

    // 3. A reload keeps the session (the refresh cookie)
    await page.reload();
    await expect(page.getByRole("heading", { name: "Welcome" })).toBeVisible({ timeout: AUTH_MS });

    // 4. Sign out from the account menu
    await page.getByRole("button", { name: new RegExp(`^Account: ${account.fullName}`) }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(page.getByRole("heading", { name: "Sign in to Docket" })).toBeVisible();

    // 5. Still signed out after a reload: the server revoked the cookie
    await page.reload();
    await expect(page.getByRole("heading", { name: "Sign in to Docket" })).toBeVisible();
  });

  test("a wrong password says so without saying which field", async ({ page }, testInfo) => {
    const account = newAccount("wrongpw", testInfo.workerIndex);
    await signUp(account);

    // 1. Sign in with the wrong password
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill(account.email);
    await page.getByLabel("Password", { exact: true }).fill("not the password");
    await page.getByRole("button", { name: "Sign in" }).click();

    // 2. The generic message, and the password cleared
    await expect(page.getByText("Email or password is incorrect.")).toBeVisible({
      timeout: AUTH_MS,
    });
    await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
  });
});
