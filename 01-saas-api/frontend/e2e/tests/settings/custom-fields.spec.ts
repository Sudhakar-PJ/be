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
    await dialog.getByRole("combobox", { name: "Applies to" }).click();
    await page.getByRole("combobox", { name: "Find a project" }).fill("platf");
    await page.getByRole("option", { name: /^Platform API/ }).click();
    await expect(dialog.getByRole("combobox", { name: "Applies to" })).toHaveText("Platform API");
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

    // 4. Back in Custom fields, the owner renames it and adds an option.
    await page.goto(`/w/${workspaceId}/settings/fields`);
    await page.getByRole("button", { name: "Edit field Environment" }).click();
    const edit = page.getByRole("dialog", { name: "Edit “Environment”" });
    await edit.getByLabel("Name", { exact: true }).fill("Stage");
    await edit.getByLabel("Options").fill("staging\nproduction\npreview");
    await edit.getByRole("button", { name: "Save field" }).click();
    await expect(page.getByText("Field “Stage” saved")).toBeVisible();
    await expect(page.getByText("Dropdown: staging, production, preview")).toBeVisible();

    // 5. Delete field Stage, confirm.
    await page.getByRole("button", { name: "Delete field Stage" }).click();
    await page
      .getByRole("alertdialog", { name: "Delete “Stage”?" })
      .getByRole("button", { name: "Delete field" })
      .click();
    await expect(page.getByText("Field “Stage” deleted")).toBeVisible();
    await expect(page.getByText("No custom fields yet")).toBeVisible();
  });
});
