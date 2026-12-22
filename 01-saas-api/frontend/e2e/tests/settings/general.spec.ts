import { createWorkspace, newAccount, signUp, waitForAuditActions } from "../../support/api";
import { expect, test } from "../../support/test";
import { signInThroughUi } from "../../support/ui";
import { requireWrites } from "../../support/writes";

test.describe("Workspace settings", () => {
  requireWrites();

  test("rename-policies-and-audit", async ({ page }, testInfo) => {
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

    // 3. Security: the owner stops members creating access tokens, saves, reloads.
    const security = page.getByRole("region", { name: "Security" });
    const tokens = security.getByRole("checkbox", { name: "Members can create access tokens" });
    await expect(tokens).toBeChecked();
    await tokens.click();
    await security.getByRole("button", { name: "Save security settings" }).click();
    await expect(page.getByText("Security settings saved")).toBeVisible();
    await page.reload();
    await expect(
      page
        .getByRole("region", { name: "Security" })
        .getByRole("checkbox", { name: "Members can create access tokens" }),
    ).not.toBeChecked();

    // 3b. Requiring two-step verification without it set up would lock the owner out.
    await page
      .getByRole("region", { name: "Security" })
      .getByRole("checkbox", { name: "Require two-step verification" })
      .click();
    await page.getByRole("button", { name: "Save security settings" }).click();
    await page
      .getByRole("alertdialog", { name: "Require two-step verification?" })
      .getByRole("button", { name: "Turn it on" })
      .click();
    await expect(page.getByText("This would lock you out, so nothing was saved")).toBeVisible();
    await expect(page.getByRole("link", { name: "Set up two-step verification" })).toBeVisible();
    await page.getByRole("button", { name: "Discard changes" }).click();

    // 4. A one-letter name.
    await page.getByLabel("Workspace name").fill("H");
    await page.getByRole("button", { name: "Save name" }).click();
    await expect(page.getByText("Use at least 2 characters")).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Workspace name")).toHaveValue("Harbor Labs EU");

    // 5. Settings › Audit log lists the rename and the policy change. The outbox writes the
    //    entries a moment after the request: wait for them through the API, then open the page.
    await waitForAuditActions(owner, workspaceId, [
      "workspace.updated",
      "workspace.security_policy_updated",
    ]);
    await page.goto(`/w/${workspaceId}/settings/audit`);
    const log = page.getByRole("list", { name: "Audit log" });
    await expect(log.getByText("renamed the workspace to “Harbor Labs EU”")).toBeVisible();
    await expect(log.getByText("Members can no longer create access tokens")).toBeVisible();

    // 6. Narrowed to webhooks, nothing matches.
    await page.getByRole("button", { name: "Show Everything" }).click();
    await page.getByRole("menuitemcheckbox", { name: "Webhooks" }).click();
    await page.keyboard.press("Escape");
    // Let the menu finish closing: a click during its exit animation counts as "outside".
    await expect(page.getByRole("menu")).toBeHidden();
    await expect(page.getByText("Nothing matches these filters")).toBeVisible();
    await expect(page).toHaveURL(/action=webhook\./);

    // 7. Workspace changes from today: the rename is back.
    await page.getByRole("button", { name: "Show Webhooks" }).click();
    await page.getByRole("menuitemcheckbox", { name: "Workspace" }).click();
    await page.getByRole("menuitemcheckbox", { name: "Webhooks" }).click();
    await page.keyboard.press("Escape");
    // Let the menu finish closing: a click during its exit animation counts as "outside".
    await expect(page.getByRole("menu")).toBeHidden();
    const today = new Date();
    const day = [
      today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, "0"),
      String(today.getDate()).padStart(2, "0"),
    ].join("-");
    await page.getByLabel("From", { exact: true }).fill(day);
    await page.getByLabel("To", { exact: true }).fill(day);
    await expect(page).toHaveURL(new RegExp(`from=${day}.*to=${day}|to=${day}.*from=${day}`));
    await expect(log.getByText("renamed the workspace to “Harbor Labs EU”")).toBeVisible();
  });
});
