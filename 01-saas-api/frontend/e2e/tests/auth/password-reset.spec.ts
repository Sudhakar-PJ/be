import { expect, test } from "../../support/test";

import { newAccount, signUp } from "../../support/api";
import { emailedLink } from "../../support/mail";
import { AUTH_MS, requireMail } from "../../support/writes";

test.describe("Password reset", () => {
  requireMail();

  test("forgot password → emailed link → new password → sign in", async ({ page }, testInfo) => {
    const account = newAccount("reset", testInfo.workerIndex);
    await signUp(account);
    const newPassword = `${account.password}-changed`;

    // 1. Ask for a reset link from the sign-in page
    await page.goto("/login");
    await page.getByRole("link", { name: "Forgot password?" }).click();
    // Both pages have an Email field: wait for the reset page before typing
    await expect(page.getByRole("heading", { name: "Reset your password" })).toBeVisible();
    await page.getByLabel("Email", { exact: true }).fill(account.email);
    await page.getByRole("button", { name: "Send reset link" }).click();
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();

    // 2. Open the emailed link and choose a new password
    const link = await emailedLink(account.email, "/reset-password");
    await page.goto(link);
    await expect(page).toHaveURL(/\/reset-password$/); // the token is gone from the address bar
    await page.getByLabel("New password").fill(newPassword);
    await page.getByRole("button", { name: "Change password" }).click();

    // 3. Sign in: the old password no longer works, the new one does
    await expect(page.getByText("Password changed")).toBeVisible({ timeout: AUTH_MS });
    await page.getByLabel("Email", { exact: true }).fill(account.email);
    await page.getByLabel("Password", { exact: true }).fill(account.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Email or password is incorrect.")).toBeVisible({
      timeout: AUTH_MS,
    });
    await page.getByLabel("Password", { exact: true }).fill(newPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "Welcome" })).toBeVisible({ timeout: AUTH_MS });

    // 4. The link is single-use
    await page.goto(link);
    await page.getByLabel("New password").fill(`${newPassword}-again`);
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(
      page.getByRole("heading", { name: "This reset link can't be used" }),
    ).toBeVisible();
  });
});
