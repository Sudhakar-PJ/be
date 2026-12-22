import { createWorkspace, newAccount, seedProject, signUp, taskTitles } from "../../support/api";
import { expect, test } from "../../support/test";
import { AUTH_MS, requireWrites } from "../../support/writes";

test.describe("Task list", () => {
  requireWrites();

  test("filters live in the URL (reload, shared link), search waits for typing, create once", async ({
    page,
    context,
  }, testInfo) => {
    const owner = newAccount("tasks", testInfo.workerIndex);
    await signUp(owner);
    const workspaceId = await createWorkspace(owner, "Harbor Labs");
    const projectId = await seedProject(owner, workspaceId, { name: "Platform API", key: "API" }, [
      { title: "Rotate JWT signing keys", status: "IN_PROGRESS", priority: "URGENT" },
      { title: "Webhook retries forever on 410", status: "TODO", priority: "HIGH" },
      { title: "Export streams NDJSON", status: "IN_PROGRESS", priority: "LOW" },
    ]);

    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill(owner.email);
    await page.getByLabel("Password", { exact: true }).fill(owner.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "Harbor Labs" })).toBeVisible({
      timeout: AUTH_MS,
    });

    // 1. The project opens on its tasks, newest first, with IDs from the project key
    await page.goto(`/w/${workspaceId}/projects/${projectId}`);
    const rows = page.getByRole("row");
    await expect(rows.nth(1)).toContainText("API-3");
    await expect(rows.nth(1)).toContainText("Export streams NDJSON");
    await expect(page.getByRole("status")).toHaveText("3 tasks");

    // 2. A status filter goes into the URL and narrows the list; it takes several values
    await page.getByRole("button", { name: /^Status:/ }).click();
    await page.getByRole("menuitemcheckbox", { name: "In progress" }).click();
    await expect(page).toHaveURL(/status=IN_PROGRESS/);
    await expect(page.getByText("Webhook retries forever on 410")).toBeHidden();
    await expect(page.getByRole("status")).toHaveText("2 tasks");
    await page.getByRole("menuitemcheckbox", { name: "To do" }).click();
    await expect(page).toHaveURL(/status=TODO(,|%2C)IN_PROGRESS/);
    await expect(page.getByRole("status")).toHaveText("3 tasks");
    await page.getByRole("menuitemcheckbox", { name: "To do" }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("status")).toHaveText("2 tasks");

    // A sort goes into the URL too: priority puts the urgent one first
    await page.getByRole("combobox", { name: "Sort" }).click();
    await page.getByRole("option", { name: "Priority" }).click();
    await expect(page).toHaveURL(/sort=priority/);
    await expect(rows.nth(1)).toContainText("Rotate JWT signing keys");

    // 3. It survives a reload…
    await page.reload();
    await expect(
      page.getByRole("button", { name: "Remove filter: Status: In progress" }),
    ).toBeVisible();
    await expect(page.getByText("Rotate JWT signing keys")).toBeVisible();
    await expect(page.getByText("Webhook retries forever on 410")).toBeHidden();

    // 4. …and a shared link opens the same list in another tab
    const shared = await context.newPage();
    await shared.goto(page.url());
    await expect(shared.getByText("Export streams NDJSON")).toBeVisible({ timeout: AUTH_MS });
    await expect(shared.getByText("Webhook retries forever on 410")).toBeHidden();
    await shared.close();

    // 5. Search narrows further once typing pauses
    await page.getByRole("searchbox", { name: "Search tasks" }).pressSequentially("jwt");
    await expect(page).toHaveURL(/q=jwt/);
    await expect(page.getByText("Export streams NDJSON")).toBeHidden();
    await expect(page.getByText("Rotate JWT signing keys")).toBeVisible();

    // 6. Clear all brings everything back (the order stays: it isn't a filter)
    await page.getByRole("button", { name: "Clear all" }).click();
    await expect(page.getByRole("status")).toHaveText("3 tasks");
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}\\?sort=priority$`));
    await page.getByRole("combobox", { name: "Sort" }).click();
    await page.getByRole("option", { name: "Newest first" }).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${projectId}$`));

    // 7. New task, double-clicked: one task, at the top of the list
    await page.getByRole("button", { name: "New task" }).click();
    const create = page.getByRole("dialog", { name: "New task" });
    await create.getByLabel("Title").fill("Return 412 on a stale If-Match");
    await create.getByRole("button", { name: "Create task" }).dblclick();
    await expect(page.getByText("API-4 created")).toBeVisible();
    await expect(rows.nth(1)).toContainText("Return 412 on a stale If-Match");
    expect(await taskTitles(owner, workspaceId, projectId)).toEqual([
      "Return 412 on a stale If-Match",
      "Export streams NDJSON",
      "Webhook retries forever on 410",
      "Rotate JWT signing keys",
    ]);
  });
});
