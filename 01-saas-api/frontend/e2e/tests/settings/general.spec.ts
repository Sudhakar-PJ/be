import { createWorkspace, newAccount, signUp } from "../../support/api";
import { expect, test } from "../../support/test";
import { signInThroughUi } from "../../support/ui";
import { requireWrites } from "../../support/writes";

test.describe("Workspace settings", () => {
  requireWrites();

  test("rename-and-policies", async ({ page }, testInfo) => {
    const owner = newAccount("owner", testInfo.workerIndex);
    await signUp(owner);
    const workspaceId = await createWorkspace(owner, "Harbor Labs");
    await signInThroughUi(page, owner, "Harbor Labs");

    // 1. The owner opens Settings › General, enters " Harbor Labs EU " and saves.
    await page.goto(`/w/${workspaceId}/settings/general`);
    const name = page.getByLabel("Workspace name");
    await name.fill(" Harbor Labs EU ");
    await page.getByRole("button", { name: "Save name" }).click();
    await expect(page.getByText("Workspace renamed")).toBeVisible();
    await expect(page.getByRole("button", { name: /Harbor Labs EU/ })).toBeVisible();

    // 2. The owner reloads.
    await page.reload();
    await expect(page.getByLabel("Workspace name")).toHaveValue("Harbor Labs EU");

    // 3. The Security region.
    await expect(
      page
        .getByRole("region", { name: "Security" })
        .getByText("These can't be changed in the app yet."),
    ).toBeVisible();

    // 4. A one-letter name.
    await page.getByLabel("Workspace name").fill("H");
    await page.getByRole("button", { name: "Save name" }).click();
    await expect(page.getByText("Use at least 2 characters")).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Workspace name")).toHaveValue("Harbor Labs EU");
  });
});
