import type { Page } from "@playwright/test";

import { createWorkspace, getTask, newAccount, seedProject, signUp } from "../../support/api";
import { expect, test } from "../../support/test";
import { AUTH_MS, requireWrites } from "../../support/writes";

/** A board column, by its status label. */
const column = (page: Page, label: string) =>
  page.getByRole("region", { name: new RegExp(`^${label}`) });

/** The task ID a card opens (its link carries `?task=`). */
async function taskId(page: Page, title: string): Promise<string> {
  const href = await page.getByRole("link", { name: title, exact: true }).getAttribute("href");
  const id = new URL(href ?? "", "http://x").searchParams.get("task");
  if (!id) throw new Error(`no task id for ${title}`);
  return id;
}

/** Drags a card by mouse onto another column, with the small moves dnd-kit needs. */
async function drag(page: Page, title: string, to: string) {
  const card = page.getByRole("link", { name: title, exact: true });
  const from = await card.boundingBox();
  const target = await column(page, to).boundingBox();
  if (!from || !target) throw new Error("not on screen");
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 20, from.y + from.height / 2, { steps: 4 });
  await page.mouse.move(target.x + target.width / 2, target.y + 80, { steps: 12 });
  await page.mouse.up();
}

test.describe("Task board", () => {
  requireWrites();

  test("moves cards by mouse and keyboard; a refused move snaps back", async ({
    page,
  }, testInfo) => {
    const owner = newAccount("board", testInfo.workerIndex);
    await signUp(owner);
    const workspaceId = await createWorkspace(owner, "Harbor Labs");
    const projectId = await seedProject(owner, workspaceId, { name: "Platform API", key: "API" }, [
      { title: "Draft the board", status: "TODO" },
      { title: "Parent with a subtask", status: "IN_REVIEW" },
    ]);

    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill(owner.email);
    await page.getByLabel("Password", { exact: true }).fill(owner.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "Harbor Labs" })).toBeVisible({
      timeout: AUTH_MS,
    });

    // 1. The board: a column per status
    await page.goto(`/w/${workspaceId}/projects/${projectId}/board`);
    await expect(column(page, "To do").getByText("Draft the board")).toBeVisible();
    await expect(column(page, "In review").getByText("Parent with a subtask")).toBeVisible();
    const draft = await taskId(page, "Draft the board");

    // 2. Mouse: To do → In progress, saved
    await drag(page, "Draft the board", "In progress");
    await expect(column(page, "In progress").getByText("Draft the board")).toBeVisible();
    await expect(column(page, "To do").getByText("Draft the board")).toBeHidden();
    await expect
      .poll(async () => (await getTask(owner, workspaceId, draft)).status)
      .toBe("IN_PROGRESS");

    // 3. Keyboard: Space, right arrow, Space → In review, saved
    // Each step waits for what a screen reader hears: dnd-kit measures the columns in the
    // frame after pick-up, and ignores an arrow pressed before then.
    await page.getByRole("link", { name: "Draft the board", exact: true }).focus();
    await page.keyboard.press("Space");
    await expect(page.getByText("Over In progress.")).toBeAttached();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByText("Over In review.")).toBeAttached();
    await page.keyboard.press("Space");
    await expect(column(page, "In review").getByText("Draft the board")).toBeVisible();
    await expect
      .poll(async () => (await getTask(owner, workspaceId, draft)).status)
      .toBe("IN_REVIEW");
    // Focus comes back to the card, ready for the next move.
    await expect(page.getByRole("link", { name: "Draft the board", exact: true })).toBeFocused();

    // 4. A parent with an open subtask can't be done: the card snaps back, a toast says why
    await page.getByRole("link", { name: "Parent with a subtask", exact: true }).click();
    const sheet = page.getByRole("dialog");
    await sheet.getByRole("textbox", { name: "New subtask title" }).fill("Rotate staging keys");
    await sheet.getByRole("button", { name: "Add" }).click();
    await expect(sheet.getByText("0 of 1 done")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();

    const parent = await taskId(page, "Parent with a subtask");
    await drag(page, "Parent with a subtask", "Done");
    await expect(page.getByText("API-2 stayed in In review")).toBeVisible();
    await expect(column(page, "In review").getByText("Parent with a subtask")).toBeVisible();
    await expect(column(page, "Done").getByText("Parent with a subtask")).toBeHidden();
    expect((await getTask(owner, workspaceId, parent)).status).toBe("IN_REVIEW");
  });
});
