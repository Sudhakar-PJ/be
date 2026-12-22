import { createWorkspace, newAccount, projectKeys, signUp } from "../../support/api";
import { expect, test } from "../../support/test";
import { AUTH_MS, requireWrites } from "../../support/writes";

test.describe("Projects", () => {
  requireWrites();

  test("create once on a double click, refuse a taken key, edit, archive, delete", async ({
    page,
  }, testInfo) => {
    const owner = newAccount("projects", testInfo.workerIndex);
    await signUp(owner);
    const workspaceId = await createWorkspace(owner, "Harbor Labs");

    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill(owner.email);
    await page.getByLabel("Password", { exact: true }).fill(owner.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "Harbor Labs" })).toBeVisible({
      timeout: AUTH_MS,
    });

    // 1. Create, double-clicking the button: one project
    await page.getByRole("link", { name: "Projects" }).click();
    // The overview has a New project button too: wait for the list page itself (its title),
    // not just the URL, which changes before the page does.
    await expect(page).toHaveURL(new RegExp(`/w/${workspaceId}/projects$`));
    await expect(page.getByRole("heading", { level: 1, name: "Projects" })).toBeVisible();
    await page.getByRole("button", { name: "New project" }).first().click();
    const create = page.getByRole("dialog", { name: "New project" });
    await create.getByLabel("Name").fill("Platform API");
    await expect(create.getByLabel("Key")).toHaveValue("PA");
    await create.getByRole("button", { name: "Create project" }).dblclick();
    await expect(page.getByRole("heading", { name: "Platform API" })).toBeVisible();
    expect(await projectKeys(owner, workspaceId)).toEqual(["PA"]);

    // 2. The same key again: refused on the key field
    await page.getByRole("link", { name: "Projects" }).click();
    // The overview has a New project button too: wait for the list page itself (its title),
    // not just the URL, which changes before the page does.
    await expect(page).toHaveURL(new RegExp(`/w/${workspaceId}/projects$`));
    await expect(page.getByRole("heading", { level: 1, name: "Projects" })).toBeVisible();
    await page.getByRole("button", { name: "New project" }).first().click();
    await create.getByLabel("Name").fill("Payments");
    await create.getByLabel("Key").fill("PA");
    await create.getByRole("button", { name: "Create project" }).click();
    await expect(
      create.getByText("Another project in this workspace uses this key. Try a different one."),
    ).toBeVisible();
    await create.getByLabel("Key").fill("PAY");
    await create.getByRole("button", { name: "Create project" }).click();
    await expect(page.getByRole("heading", { name: "Payments" })).toBeVisible();

    // 3. Edit, from the project's About tab (it opens on its tasks)
    await page.getByRole("link", { name: "About" }).click();
    await page.getByRole("button", { name: "Edit" }).click();
    const edit = page.getByRole("dialog", { name: "Edit project" });
    await edit.getByLabel("Name").fill("Payments Core");
    await edit.getByLabel("Private project").check();
    await edit.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("heading", { name: "Payments Core" })).toBeVisible();
    await expect(page.getByText("Project members, its creator and workspace admins")).toBeVisible();

    // 4. Archive, then undo from the toast
    await page.getByRole("button", { name: "Archive" }).click();
    await expect(page.getByRole("button", { name: "Unarchive" })).toBeVisible();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByRole("button", { name: "Archive" })).toBeVisible();

    // 5. Archived for real: the list's status filter and search find it; it takes no new
    // tasks; then unarchive it again
    await page.getByRole("button", { name: "Archive" }).click();
    await expect(page.getByRole("button", { name: "Unarchive" })).toBeVisible();
    await page.goto(`/w/${workspaceId}/projects?status=archived`);
    await expect(page.getByRole("link", { name: "Payments Core" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Platform API" })).toHaveCount(0);
    await page.getByRole("searchbox", { name: "Search projects" }).pressSequentially("plat");
    await expect(page.getByText("No projects match")).toBeVisible();
    await page.getByRole("button", { name: "Show all projects" }).click();
    await expect(page).toHaveURL(new RegExp(`/w/${workspaceId}/projects$`));
    await page.getByRole("link", { name: "Payments Core" }).click();
    await expect(page.getByText(/This project is archived/)).toBeVisible();
    await expect(page.getByRole("button", { name: "New task" })).toHaveCount(0);
    await page.getByRole("link", { name: "About" }).click();
    await page.getByRole("button", { name: "Unarchive" }).click();
    await expect(page.getByRole("button", { name: "Archive" })).toBeVisible();

    // 6. Delete, typing the key: back on the list, which no longer has it
    await page.getByRole("button", { name: "Delete" }).click();
    const confirm = page.getByRole("alertdialog");
    await confirm.getByLabel("Project key").fill("pay");
    await confirm.getByRole("button", { name: "Delete project" }).click();
    await expect(page).toHaveURL(new RegExp(`/w/${workspaceId}/projects$`));
    await expect(page.getByRole("link", { name: "Platform API" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Payments Core" })).toHaveCount(0);
    expect(await projectKeys(owner, workspaceId)).toEqual(["PA"]);
  });
});
