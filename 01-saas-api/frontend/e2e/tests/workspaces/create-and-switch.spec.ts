import { expect, test } from "../../support/test";

import { newAccount, signUp } from "../../support/api";
import { AUTH_MS, requireWrites } from "../../support/writes";

test.describe("Workspaces", () => {
  requireWrites();

  test("create two workspaces, switch between them, come back to the last one", async ({
    page,
  }, testInfo) => {
    const account = newAccount("ws", testInfo.workerIndex);
    await signUp(account);
    const suffix = account.email.split("@")[0]?.slice(-8) ?? "x";

    // 1. Sign in: no workspace yet, so Home offers to create one
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill(account.email);
    await page.getByLabel("Password", { exact: true }).fill(account.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "Create your first workspace" })).toBeVisible({
      timeout: AUTH_MS,
    });

    // 2. Create the first workspace; the short name follows the name
    await page.getByLabel("Workspace name").fill(`Harbor ${suffix}`);
    await expect(page.getByLabel("Short name")).toHaveValue(`harbor-${suffix}`);
    await page.getByRole("button", { name: "Create workspace" }).click();
    await expect(page.getByRole("heading", { name: `Harbor ${suffix}` })).toBeVisible();
    await expect(page.getByText("Owner", { exact: true }).first()).toBeVisible();

    // 3. Create a second one from the switcher
    await page.getByRole("button", { name: new RegExp(`^Workspace: Harbor ${suffix}`) }).click();
    await page.getByRole("menuitem", { name: "Create workspace" }).click();
    await page.getByLabel("Workspace name").fill(`North ${suffix}`);
    await page.getByRole("button", { name: "Create workspace" }).click();
    await expect(page.getByRole("heading", { name: `North ${suffix}` })).toBeVisible();

    // 4. Switch back to the first
    await page.getByRole("button", { name: new RegExp(`^Workspace: North ${suffix}`) }).click();
    await page.getByRole("menuitem", { name: new RegExp(`Harbor ${suffix}`) }).click();
    await expect(page.getByRole("heading", { name: `Harbor ${suffix}` })).toBeVisible();

    // 5. Home opens the last workspace used
    await page.goto("/");
    await expect(page.getByRole("heading", { name: `Harbor ${suffix}` })).toBeVisible();
  });
});
