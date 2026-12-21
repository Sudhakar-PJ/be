import { addMember, createWorkspace, newAccount, signUp, verifyEmail } from "../../support/api";
import { clientIpHeader, expect, test } from "../../support/test";
import { signInThroughUi } from "../../support/ui";
import { requireMail } from "../../support/writes";

test.describe("Members, roles and invitations", () => {
  requireMail();

  test("member-cannot-manage", async ({ page, browser }, testInfo) => {
    const owner = newAccount("owner", testInfo.workerIndex);
    const member = newAccount("member", testInfo.workerIndex);
    const admin = newAccount("admin", testInfo.workerIndex);
    await signUp(owner);
    for (const account of [member, admin]) {
      await signUp(account);
      await verifyEmail(account);
    }
    const workspaceId = await createWorkspace(owner, "Harbor Labs");
    await addMember(owner, workspaceId, member, "MEMBER");
    await addMember(owner, workspaceId, admin, "ADMIN");

    // 1. A Member signs in and opens Settings › Members by URL.
    await signInThroughUi(page, member, "Harbor Labs");
    await page.goto(`/w/${workspaceId}/settings/members`);
    await expect(page.getByText("Only owners and admins can open this page")).toBeVisible();

    // 2. An Admin signs in and opens Settings › Members.
    // A second browser, with its own client IP like the test's own page.
    const adminContext = await browser.newContext({
      extraHTTPHeaders: clientIpHeader(admin.email),
    });
    const adminPage = await adminContext.newPage();
    await signInThroughUi(adminPage, admin, "Harbor Labs");
    await adminPage.goto(`/w/${workspaceId}/settings/members`);
    await expect(adminPage.getByText(owner.fullName)).toBeVisible();
    await expect(
      adminPage.getByText("Only owners can change roles or remove members."),
    ).toBeVisible();
    await expect(adminPage.getByRole("combobox", { name: /^Role of/ })).toHaveCount(0);
    await expect(adminPage.getByRole("button", { name: "Send invitation" })).toBeVisible();
    await adminContext.close();
  });
});
