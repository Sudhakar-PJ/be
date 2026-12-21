import { createWorkspace, newAccount, seedProject, signUp } from "../../support/api";
import { expect, test } from "../../support/test";
import { signInThroughUi } from "../../support/ui";
import { requireWrites } from "../../support/writes";

test.describe("Workspace settings", () => {
  requireWrites();

  test("custom-field-lifecycle", async ({ page }, testInfo) => {
    const owner = newAccount("owner", testInfo.workerIndex);
    await signUp(owner);
    const workspaceId = await createWorkspace(owner, "Harbor Labs");
    const projectId = await seedProject(
      owner,
      workspaceId,
      { name: "Platform API", key: "API" },
      [],
    );
    await signInThroughUi(page, owner, "Harbor Labs");

    // 1. The owner opens Settings › Custom fields.
    await page.goto(`/w/${workspaceId}/settings/fields`);
    await expect(page.getByText("No custom fields yet")).toBeVisible();

    // 2. New field: Environment, Dropdown, staging and production, Required.
    await page.getByRole("button", { name: "New field" }).click();
    const dialog = page.getByRole("dialog", { name: "New custom field" });
    await dialog.getByLabel("Name", { exact: true }).fill("Environment");
    await expect(dialog.getByLabel("Key", { exact: true })).toHaveValue("environment");
    await dialog.getByRole("combobox", { name: "Type" }).click();
    await page.getByRole("option", { name: "Dropdown" }).click();
    await dialog.getByLabel("Options").fill("staging\nproduction");
    await dialog.getByRole("checkbox", { name: "Required" }).click();
    await dialog.getByRole("button", { name: "Create field" }).click();
    await expect(page.getByText("Field “Environment” created")).toBeVisible();
    await expect(page.getByText("Dropdown: staging, production")).toBeVisible();
    await expect(page.getByText("Required", { exact: true })).toBeVisible();

    // 3. The owner opens the project and starts a new task.
    await page.goto(`/w/${workspaceId}/projects/${projectId}`);
    await page.getByRole("button", { name: "New task" }).first().click();
    const form = page.getByRole("dialog", { name: "New task" });
    await expect(form.getByText("Environment", { exact: true })).toBeVisible();
    await form.getByRole("button", { name: "Cancel" }).click();

    // 4. Back in Custom fields, Delete field Environment, confirm.
    await page.goto(`/w/${workspaceId}/settings/fields`);
    await page.getByRole("button", { name: "Delete field Environment" }).click();
    await page
      .getByRole("alertdialog", { name: "Delete “Environment”?" })
      .getByRole("button", { name: "Delete field" })
      .click();
    await expect(page.getByText("Field “Environment” deleted")).toBeVisible();
    await expect(page.getByText("No custom fields yet")).toBeVisible();
  });
});
