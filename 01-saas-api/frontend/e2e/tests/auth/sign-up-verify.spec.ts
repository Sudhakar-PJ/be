import { expect, test } from "../../support/test";

import { newAccount } from "../../support/api";
import { emailedLink } from "../../support/mail";
import { AUTH_MS, requireMail, requireWrites } from "../../support/writes";

test.describe("Sign up and verify", () => {
  requireWrites();

  test("sign up lands in the app, asking to confirm the email", async ({ page }, testInfo) => {
    const account = newAccount("signup", testInfo.workerIndex);

    // 1. Create the account
    await page.goto("/signup");
    await page.getByLabel("Full name").fill(account.fullName);
    await page.getByLabel("Email", { exact: true }).fill(account.email);
    await page.getByLabel("Password", { exact: true }).fill(account.password);
    await page.getByRole("button", { name: "Create account" }).click();

    // 2. Signed in, with the verify banner
    await expect(page.getByRole("heading", { name: "Welcome" })).toBeVisible({ timeout: AUTH_MS });
    await expect(page.getByText("Confirm your email address.")).toBeVisible();
  });

  test.describe("by email", () => {
    requireMail();

    test("the emailed link verifies the address", async ({ page }, testInfo) => {
      const account = newAccount("verify", testInfo.workerIndex);

      // 1. Sign up through the app
      await page.goto("/signup");
      await page.getByLabel("Full name").fill(account.fullName);
      await page.getByLabel("Email", { exact: true }).fill(account.email);
      await page.getByLabel("Password", { exact: true }).fill(account.password);
      await page.getByRole("button", { name: "Create account" }).click();
      await expect(page.getByText("Confirm your email address.")).toBeVisible({ timeout: AUTH_MS });

      // 2. Open the link from the verification email
      const link = await emailedLink(account.email, "/verify-email");
      await page.goto(link);
      await expect(page.getByRole("heading", { name: "Email verified" })).toBeVisible();
      await expect(page).toHaveURL(/\/verify-email$/); // the token is gone from the address bar

      // 3. Back in the app, the banner is gone
      await page.getByRole("link", { name: "Continue to Docket" }).click();
      await expect(page.getByRole("heading", { name: "Welcome" })).toBeVisible();
      await expect(page.getByText("Confirm your email address.")).toHaveCount(0);

      // 4. The same link again: used up
      await page.goto(link);
      await expect(
        page.getByRole("heading", { name: "This verification link can't be used" }),
      ).toBeVisible();
    });
  });
});
