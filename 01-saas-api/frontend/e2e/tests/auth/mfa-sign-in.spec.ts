import { expect, test } from "../../support/test";

import { enableTotp, newAccount, signUp } from "../../support/api";
import { totp } from "../../support/totp";
import { AUTH_MS, requireWrites } from "../../support/writes";

test.describe("Sign in with two-step verification", () => {
  requireWrites();

  test("password, then a wrong code, then the right one", async ({ page }, testInfo) => {
    const account = newAccount("mfa", testInfo.workerIndex);
    await signUp(account);
    const secret = await enableTotp(account);

    // 1. Password step
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill(account.email);
    await page.getByLabel("Password", { exact: true }).fill(account.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "Two-step verification" })).toBeVisible({
      timeout: AUTH_MS,
    });

    // 2. A wrong code is refused and cleared
    const valid = [-30_000, 0, 30_000].map((ms) => totp(secret, Date.now() + ms));
    const wrong = ["000000", "111111", "222222"].find((code) => !valid.includes(code)) ?? "333333";
    await page.getByLabel("Authentication code").pressSequentially(wrong);
    await expect(page.getByText("That code didn't work.", { exact: false })).toBeVisible();
    await expect(page.getByLabel("Authentication code")).toHaveValue("");

    // 3. A valid code signs in (six digits submit on their own). Not the current step's:
    //    enabling 2FA just used it, and the backend refuses a replayed step. The next step is
    //    inside its ±1-step window.
    await page
      .getByLabel("Authentication code")
      .pressSequentially(totp(secret, Date.now() + 30_000));
    await expect(page.getByRole("heading", { name: "Welcome" })).toBeVisible({ timeout: AUTH_MS });
  });
});
