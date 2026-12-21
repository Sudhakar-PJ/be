import { createWorkspace, getTask, newAccount, seedProject, signUp } from "../../support/api";
import { expect, test } from "../../support/test";
import { AUTH_MS, requireWrites } from "../../support/writes";

test.describe("Task detail", () => {
  requireWrites();

  test("a concurrent edit shows the conflict view, never a silent overwrite", async ({
    page,
    context,
  }, testInfo) => {
    const owner = newAccount("detail", testInfo.workerIndex);
    await signUp(owner);
    const workspaceId = await createWorkspace(owner, "Harbor Labs");
    const projectId = await seedProject(owner, workspaceId, { name: "Platform API", key: "API" }, [
      { title: "Rotate JWT signing keys", status: "TODO", priority: "MEDIUM" },
      { title: "Webhook retries forever on 410", status: "TODO", priority: "HIGH" },
    ]);

    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill(owner.email);
    await page.getByLabel("Password", { exact: true }).fill(owner.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "Harbor Labs" })).toBeVisible({
      timeout: AUTH_MS,
    });

    // 1. A title in the list opens the task in the side sheet; the URL names it
    await page.goto(`/w/${workspaceId}/projects/${projectId}`);
    await page.getByRole("link", { name: "Rotate JWT signing keys" }).click();
    await expect(page).toHaveURL(/task=[0-9a-f-]{36}/);
    // The sheet is named after its task; step 5 renames it ("… now"), so match the start.
    const sheet = page.getByRole("dialog", { name: /Rotate JWT signing keys/ });
    await expect(sheet.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(
      "Rotate JWT signing keys",
    );
    const taskId = new URL(page.url()).searchParams.get("task") ?? "";

    // 2. In another tab, someone saves the same task first
    const other = await context.newPage();
    await other.goto(`/w/${workspaceId}/projects/${projectId}/tasks/${taskId}`);
    const otherForm = other.getByRole("form", { name: "Task details" });
    await expect(otherForm.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(
      "Rotate JWT signing keys",
      { timeout: AUTH_MS },
    );
    await otherForm.getByRole("combobox", { name: "Priority" }).click();
    await other.getByRole("option", { name: "Low" }).click();
    await otherForm
      .getByRole("textbox", { name: "Description" })
      .fill("Keys rotate every 90 days.");
    await otherForm.getByRole("button", { name: "Save changes" }).click();
    await expect(otherForm.getByText("Saved", { exact: true })).toBeVisible();

    // 3. This tab, still on the version it loaded, changes the priority and the title
    await sheet.getByRole("combobox", { name: "Priority" }).click();
    await page.getByRole("option", { name: "Urgent" }).click();
    await sheet
      .getByRole("textbox", { name: "Title", exact: true })
      .fill("Rotate JWT signing keys now");
    await sheet.getByRole("button", { name: "Save changes" }).click();

    // 4. Nothing is overwritten: the conflict view shows both sides
    const conflict = sheet.getByRole("region", { name: "Someone else saved this task first" });
    await expect(conflict).toBeVisible();
    const both = conflict.getByRole("group", { name: "Priority" });
    await expect(both.getByRole("radio", { name: /Yours\s*Urgent/ })).toBeChecked();
    await expect(both.getByRole("radio", { name: /Theirs\s*Low/ })).toBeVisible();
    await expect(conflict).toContainText("Your other changes, kept");
    await expect(conflict).toContainText("Rotate JWT signing keys now");
    await expect(conflict).toContainText("Their changes, kept");
    await expect(conflict).toContainText("Keys rotate every 90 days.");
    expect((await getTask(owner, workspaceId, taskId)).priority).toBe("LOW");

    // 5. Keeping theirs for the priority saves my title on top of their version
    await both.getByRole("radio", { name: /Theirs/ }).check();
    await conflict.getByRole("button", { name: "Save with my changes" }).click();
    await expect(sheet.getByText("Saved", { exact: true })).toBeVisible();
    const saved = await getTask(owner, workspaceId, taskId);
    expect(saved).toMatchObject({ title: "Rotate JWT signing keys now", priority: "LOW" });
    await expect(sheet.getByRole("textbox", { name: "Description" })).toHaveValue(
      "Keys rotate every 90 days.",
    );
    await other.close();

    // 6. A subtask; the parent can't be done while it's open
    await sheet.getByRole("textbox", { name: "New subtask title" }).fill("Rotate staging keys");
    await sheet.getByRole("button", { name: "Add" }).click();
    await expect(sheet.getByRole("link", { name: "Rotate staging keys" })).toBeVisible();
    await expect(sheet.getByText("0 of 1 done")).toBeVisible();
    await sheet.getByRole("combobox", { name: "Status" }).click();
    await page.getByRole("option", { name: "Done" }).click();
    await sheet.getByRole("button", { name: "Save changes" }).click();
    await expect(sheet.getByText("Its subtasks aren't all done")).toBeVisible();
    await sheet.getByRole("button", { name: "Discard" }).click();

    // 7. A link to another task, shown from this side
    await sheet.getByRole("combobox", { name: "Link type" }).click();
    await page.getByRole("option", { name: "Blocks" }).click();
    await sheet.getByRole("button", { name: "Link a task" }).click();
    await page.getByRole("textbox", { name: "Find a task to link" }).fill("webhook");
    await page.getByRole("button", { name: /Webhook retries forever on 410/ }).click();
    const links = sheet.getByRole("region", { name: "Linked tasks" });
    await expect(links.getByRole("listitem")).toContainText("Blocks");
    await expect(links.getByRole("listitem")).toContainText("Webhook retries forever on 410");
  });

  test("the email link opens the right workspace and task; trash has undo", async ({
    page,
  }, testInfo) => {
    const owner = newAccount("deeplink", testInfo.workerIndex);
    await signUp(owner);
    const workspaceId = await createWorkspace(owner, "Harbor Labs");
    const projectId = await seedProject(owner, workspaceId, { name: "Platform API", key: "API" }, [
      { title: "Rotate JWT signing keys" },
    ]);

    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill(owner.email);
    await page.getByLabel("Password", { exact: true }).fill(owner.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "Harbor Labs" })).toBeVisible({
      timeout: AUTH_MS,
    });
    await page.goto(`/w/${workspaceId}/projects/${projectId}`);
    await page.getByRole("link", { name: "Rotate JWT signing keys" }).click();
    const taskId = new URL(page.url()).searchParams.get("task") ?? "";

    // 1. The link from an email: /projects/{project}/tasks/{task}?workspace={workspace}
    await page.goto(`/projects/${projectId}/tasks/${taskId}?workspace=${workspaceId}`);
    await expect(page).toHaveURL(`/w/${workspaceId}/projects/${projectId}/tasks/${taskId}`);
    await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(
      "Rotate JWT signing keys",
    );

    // 2. A link without its workspace goes home with a message, not to a broken page
    await page.goto(`/projects/${projectId}/tasks/${taskId}`);
    await expect(page.getByText("That task link isn't complete")).toBeVisible();

    // 3. Moving it to the trash leaves the page; Undo brings it back
    await page.goto(`/w/${workspaceId}/projects/${projectId}/tasks/${taskId}`);
    await page.getByRole("button", { name: "Move to trash" }).click();
    await expect(page).toHaveURL(`/w/${workspaceId}/projects/${projectId}`);
    await expect(page.getByText("API-1 moved to the trash")).toBeVisible();
    await expect(page.getByRole("link", { name: "Rotate JWT signing keys" })).toBeHidden();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByText("API-1 restored")).toBeVisible();
    await expect(page.getByRole("link", { name: "Rotate JWT signing keys" })).toBeVisible();
  });
});
