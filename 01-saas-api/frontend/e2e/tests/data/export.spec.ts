import { readFile } from "node:fs/promises";

import { createWorkspace, newAccount, seedProject, signUp } from "../../support/api";
import { expect, test } from "../../support/test";
import { signInThroughUi } from "../../support/ui";
import { requireWrites } from "../../support/writes";

test.describe("Trash and export", () => {
  requireWrites();

  test("export-the-workspace", async ({ page }, testInfo) => {
    const owner = newAccount("owner", testInfo.workerIndex);
    await signUp(owner);
    const workspaceId = await createWorkspace(owner, "Harbor Labs");
    await seedProject(owner, workspaceId, { name: "Platform API", key: "API" }, [
      { title: "Fix the login bug" },
    ]);
    // Chromium would open its native save dialog, which tests can't drive: take the download
    // path every other browser takes.
    await page.addInitScript(() => {
      delete (globalThis as { showSaveFilePicker?: unknown }).showSaveFilePicker;
    });
    await signInThroughUi(page, owner, "Harbor Labs");

    // 1. Settings › Export, Export workspace.
    await page.goto(`/w/${workspaceId}/settings/export`);
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export workspace" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/-export-\d{4}-\d{2}-\d{2}\.ndjson$/);
    await expect(page.getByText(/^Saved .*-export-\d{4}-\d{2}-\d{2}\.ndjson/)).toBeVisible();
    // The end line's counts.
    await expect(page.getByText(/: 1 project, 1 task, \d+ audit log entr(y|ies)\.$/)).toBeVisible();

    // 2. The file.
    const text = await readFile(await file.path(), "utf8");
    const lines = text.split("\n").filter((line) => line !== "");
    const rows = lines.map((line) => JSON.parse(line) as unknown);
    expect(rows.length).toBeGreaterThan(2);
    expect(text).toContain("Platform API");
    expect(text).toContain("Fix the login bug");
    // The last line says the file is whole.
    expect(rows.at(-1)).toMatchObject({ type: "end", counts: { project: 1, task: 1 } });
  });
});
