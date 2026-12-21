import { addMember, createWorkspace, newAccount, signUp, verifyEmail } from "../../support/api";
import { expect, test } from "../../support/test";
import { signInThroughUi } from "../../support/ui";
import { requireMail } from "../../support/writes";

test.describe("Members, roles and invitations", () => {
  requireMail();

  test("owner-manages-members", async ({ page }, testInfo) => {
    const owner = newAccount("owner", testInfo.workerIndex);
    const dana = newAccount("dana", testInfo.workerIndex);
    await signUp(owner);
    await signUp(dana);
    await verifyEmail(dana);
    const workspaceId = await createWorkspace(owner, "Harbor Labs");
    await addMember(owner, workspaceId, dana, "MEMBER");
    const invitee = `e2e-invitee-w${String(testInfo.workerIndex)}-${Date.now().toString(36)}@example.com`;
    await signInThroughUi(page, owner, "Harbor Labs");

    // 1. The owner opens Settings › Members.
    await page.goto(`/w/${workspaceId}/settings/members`);
    const role = page.getByRole("combobox", { name: `Role of ${dana.fullName}` });
    await expect(role).toHaveText("Member");

    // 2. The owner changes that role to Admin.
    await role.click();
    await page.getByRole("option", { name: "Admin" }).click();
    await expect(page.getByText(`${dana.fullName} is now an admin`)).toBeVisible();
    await expect(role).toHaveText("Admin");

    // 3. The owner sends an invitation to a new address as Viewer.
    await page.getByLabel("Email", { exact: true }).fill(invitee);
    await page.getByRole("combobox", { name: "Role", exact: true }).click();
    await page.getByRole("option", { name: "Viewer" }).click();
    await page.getByRole("button", { name: "Send invitation" }).click();
    await expect(page.getByText(`Invitation sent to ${invitee}`)).toBeVisible();
    await expect(
      page.getByRole("list", { name: "Pending invitations" }).getByText(invitee),
    ).toBeVisible();

    // 4. The owner withdraws it.
    await page.getByRole("button", { name: `Withdraw invitation to ${invitee}` }).click();
    await expect(page.getByText(`Invitation to ${invitee} withdrawn`)).toBeVisible();
    await expect(page.getByText("No pending invitations.")).toBeVisible();

    // 5. The owner removes the member after confirming.
    // By keyboard: the toasts from steps 2–4 can cover the row's button, and a pointer
    // resting on them pauses them.
    await page.getByRole("button", { name: `More actions for ${dana.fullName}` }).press("Enter");
    await page.getByRole("menuitem", { name: "Remove from workspace" }).press("Enter");
    const confirm = page.getByRole("alertdialog", { name: `Remove ${dana.fullName}?` });
    await confirm.getByRole("button", { name: "Remove member" }).click();
    await expect(page.getByText(`${dana.fullName} was removed`)).toBeVisible();
    await expect(page.getByRole("combobox", { name: `Role of ${dana.fullName}` })).toBeHidden();
  });
});
