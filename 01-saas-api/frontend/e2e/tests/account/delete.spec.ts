import { newAccount, signUp } from "../../support/api";
import { expect, test } from "../../support/test";
import { signInThroughUi } from "../../support/ui";
import { requireWrites } from "../../support/writes";

test.describe("Account", () => {
  requireWrites();

  test("delete-account", async ({ page }, testInfo) => {
    // Owns no workspace, so nothing needs another owner first.
    const user = newAccount("leaving", testInfo.workerIndex);
    await signUp(user);
    await signInThroughUi(page, user, "Welcome");

    // 1. Profile › Delete account…, the email in capitals, a wrong password.
    await page.goto("/account/profile");
    await page.getByRole("button", { name: "Delete account…" }).click();
    const dialog = page.getByRole("alertdialog", { name: "Delete your account?" });
    await dialog.getByLabel("Your email").fill(user.email.toUpperCase());
    await dialog.getByLabel("Password", { exact: true }).fill("not-my-password");
    await dialog.getByRole("button", { name: "Delete account" }).click();
    await expect(dialog.getByText("That isn't your password.")).toBeVisible();

    // 2. The right password.
    await dialog.getByLabel("Password", { exact: true }).fill(user.password);
    await dialog.getByRole("button", { name: "Delete account" }).click();
    await expect(page.getByText("Your account was deleted")).toBeVisible();

    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill(user.email);
    await page.getByLabel("Password", { exact: true }).fill(user.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByText("Email or password is incorrect.")).toBeVisible();
  });
});
