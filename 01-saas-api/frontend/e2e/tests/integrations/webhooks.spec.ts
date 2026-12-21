import type { Page } from "@playwright/test";

import { createWorkspace, newAccount, signUp } from "../../support/api";
import { expect, test } from "../../support/test";
import { signInThroughUi } from "../../support/ui";
import { requireWrites } from "../../support/writes";

// A reserved name: nothing is ever delivered there, and no step below creates an event.
const URL = "https://hooks.example.com/docket";

/** The shown-once secret: it's there, Done waits for the acknowledgement, then it's gone. */
async function acknowledgeSecret(page: Page): Promise<string> {
  const dialog = page.getByRole("dialog");
  const shown = dialog.getByText(/^whsec_/);
  await expect(shown).toBeVisible();
  const secret = (await shown.innerText()).trim();
  await expect(dialog.getByRole("button", { name: "Done" })).toBeDisabled();
  await dialog.getByRole("checkbox", { name: /I've saved it/ }).click();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText(secret)).toHaveCount(0);
  return secret;
}

/** By keyboard: earlier toasts can cover the row's button, and a resting pointer pauses them. */
async function menu(page: Page, item: string) {
  await page.getByRole("button", { name: `More actions for ${URL}` }).press("Enter");
  await page.getByRole("menuitem", { name: item }).press("Enter");
}

test.describe("Access tokens and webhooks", () => {
  requireWrites();

  test("webhook-lifecycle", async ({ page }, testInfo) => {
    const owner = newAccount("owner", testInfo.workerIndex);
    await signUp(owner);
    const workspaceId = await createWorkspace(owner, "Harbor Labs");
    await signInThroughUi(page, owner, "Harbor Labs");

    // 1. New webhook with an http:// URL.
    await page.goto(`/w/${workspaceId}/settings/webhooks`);
    await page.getByRole("button", { name: "New webhook" }).click();
    const form = page.getByRole("dialog", { name: "New webhook" });
    await form.getByLabel("URL").fill("http://hooks.example.com/docket");
    await form.getByRole("button", { name: "Create webhook" }).click();
    await expect(form.getByText("Use an https:// address")).toBeVisible();

    // 2. The https:// URL, Task created and Project deleted only.
    await form.getByLabel("URL").fill(URL);
    await form.getByRole("checkbox", { name: "All events" }).click();
    await form.getByRole("checkbox", { name: "Task created" }).click();
    await form.getByRole("checkbox", { name: "Project deleted" }).click();
    await form.getByRole("button", { name: "Create webhook" }).click();
    const first = await acknowledgeSecret(page);
    await expect(page.getByText(URL)).toBeVisible();
    await expect(page.getByText("Task created, Project deleted")).toBeVisible();

    // 3. Pause, then Resume.
    await menu(page, "Pause");
    await expect(page.getByText("Webhook paused")).toBeVisible();
    await expect(page.getByText("Paused", { exact: true })).toBeVisible();
    await menu(page, "Resume");
    await expect(page.getByText("Webhook resumed")).toBeVisible();

    // 4. Rotate signing secret…, confirm.
    await menu(page, "Rotate signing secret…");
    await page
      .getByRole("alertdialog", { name: "Rotate the signing secret?" })
      .getByRole("button", { name: "Rotate secret" })
      .click();
    expect(await acknowledgeSecret(page)).not.toBe(first);

    // 5. Deliveries to <url>.
    await page.getByRole("button", { name: `Deliveries to ${URL}` }).click();
    await expect(page.getByRole("dialog").getByText("No deliveries yet")).toBeVisible();
    await page.keyboard.press("Escape");

    // 6. Delete…, confirm.
    await menu(page, "Delete…");
    await page.getByRole("button", { name: "Delete webhook" }).click();
    await expect(page.getByText("Webhook deleted")).toBeVisible();
    await expect(page.getByText("No webhooks")).toBeVisible();
  });
});
