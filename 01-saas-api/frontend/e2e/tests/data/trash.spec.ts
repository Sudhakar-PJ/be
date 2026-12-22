import { createWorkspace, newAccount, seedProject, signUp, taskTitles } from "../../support/api";
import { expect, test } from "../../support/test";
import { signInThroughUi } from "../../support/ui";
import { requireWrites } from "../../support/writes";

test.describe("Trash and export", () => {
  requireWrites();

  test("trash-and-restore-a-task", async ({ page }, testInfo) => {
    const owner = newAccount("owner", testInfo.workerIndex);
    await signUp(owner);
    const workspaceId = await createWorkspace(owner, "Harbor Labs");
    const projectId = await seedProject(owner, workspaceId, { name: "Platform API", key: "API" }, [
      { title: "Fix the login bug" },
    ]);
    await signInThroughUi(page, owner, "Harbor Labs");

    // 1. The owner opens the task from the list and moves it to the trash.
    await page.goto(`/w/${workspaceId}/projects/${projectId}`);
    await page.getByRole("link", { name: "Fix the login bug", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Move to trash" }).click();
    await expect(page.getByText("API-1 moved to the trash")).toBeVisible();
    await expect(page.getByRole("link", { name: "Fix the login bug", exact: true })).toBeHidden();
    await expect.poll(() => taskTitles(owner, workspaceId, projectId)).toEqual([]);

    // 2. Settings › Trash.
    await page.goto(`/w/${workspaceId}/settings/trash`);
    const trash = page.getByRole("list", { name: "Trash" });
    await expect(trash.getByText("Fix the login bug")).toBeVisible();
    await expect(trash.getByText("API-1", { exact: true })).toBeVisible();
    await expect(trash.getByText("Task in Platform API")).toBeVisible();

    // 3. Restore Fix the login bug.
    await trash.getByRole("button", { name: "Restore Fix the login bug" }).click();
    await expect(page.getByText("Fix the login bug restored")).toBeVisible();
    await expect(page.getByText("The trash is empty")).toBeVisible();

    // 4. Open (from the toast).
    await page.getByRole("button", { name: "Open" }).click();
    await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(
      "Fix the login bug",
    );
    expect(await taskTitles(owner, workspaceId, projectId)).toEqual(["Fix the login bug"]);
  });
});
