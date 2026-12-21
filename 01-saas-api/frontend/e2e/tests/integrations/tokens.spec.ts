import { createWorkspace, newAccount, projectsStatusWithToken, signUp } from "../../support/api";
import { expect, test } from "../../support/test";
import { signInThroughUi } from "../../support/ui";
import { requireWrites } from "../../support/writes";

test.describe("Access tokens and webhooks", () => {
  requireWrites();

  test("token-shown-once-works-and-revokes", async ({ page }, testInfo) => {
    const owner = newAccount("owner", testInfo.workerIndex);
    await signUp(owner);
    const workspaceId = await createWorkspace(owner, "Harbor Labs");
    await signInThroughUi(page, owner, "Harbor Labs");

    // 1. New token "CI deploy", Full access, Create.
    await page.goto(`/w/${workspaceId}/settings/tokens`);
    await page.getByRole("button", { name: "New token" }).click();
    const form = page.getByRole("dialog", { name: "New access token" });
    await form.getByLabel("Name", { exact: true }).fill("CI deploy");
    await form.getByRole("checkbox", { name: /Full access/ }).click();
    await form.getByRole("button", { name: "Create token" }).click();
    const shown = page.getByRole("dialog").getByText(/^pat_live_/);
    await expect(shown).toBeVisible();
    const token = (await shown.innerText()).trim();
    const done = page.getByRole("dialog").getByRole("button", { name: "Done" });
    await expect(done).toBeDisabled();

    // 2. Done.
    await page
      .getByRole("dialog")
      .getByRole("checkbox", { name: /I've saved it/ })
      .click();
    await done.click();
    const list = page.getByRole("list", { name: "Access tokens" });
    await expect(list.getByText("CI deploy")).toBeVisible();
    await expect(list.getByText("Full access · made by you")).toBeVisible();
    await expect(page.getByText(token)).toHaveCount(0);

    // 3. The token is used against the API.
    expect(await projectsStatusWithToken(token, workspaceId)).toBe(200);

    // 4. Revoke CI deploy, confirm.
    await list.getByRole("button", { name: "Revoke CI deploy" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Revoke token" }).click();
    await expect(page.getByText("CI deploy revoked")).toBeVisible();
    expect(await projectsStatusWithToken(token, workspaceId)).toBe(401);
  });
});
