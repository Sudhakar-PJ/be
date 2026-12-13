import { newAccount, signUp, verifyEmail, workspaceWithInvite } from "../../support/api";
import { emailedLink } from "../../support/mail";
import { expect, test } from "../../support/test";
import { AUTH_MS, requireMail } from "../../support/writes";

test.describe("Accepting an invitation", () => {
  requireMail();

  test("a new user signs up from the invitation, confirms the email, then joins", async ({
    page,
  }, testInfo) => {
    const owner = newAccount("owner", testInfo.workerIndex);
    const invitee = newAccount("newbie", testInfo.workerIndex);
    await signUp(owner);
    const workspace = await workspaceWithInvite(owner, "Harbor Labs", invitee.email, "MEMBER");
    const invitation = await emailedLink(invitee.email, "/invitations/");

    // 1. The invitation, signed out: what it is, and a way in
    await page.goto(invitation);
    await expect(page.getByRole("heading", { name: "Join Harbor Labs on Docket" })).toBeVisible();
    await expect(page.getByText("Member", { exact: true })).toBeVisible();
    await page.getByRole("link", { name: "Create account" }).click();

    // 2. Sign up: back on the invitation, asked to confirm the email first
    await expect(page.getByRole("heading", { name: "Create your Docket account" })).toBeVisible();
    await page.getByLabel("Full name").fill(invitee.fullName);
    await page.getByLabel("Email", { exact: true }).fill(invitee.email);
    await page.getByLabel("Password", { exact: true }).fill(invitee.password);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByRole("heading", { name: "Confirm your email to join" })).toBeVisible({
      timeout: AUTH_MS,
    });

    // 3. Confirm in another tab, as from an email client, then come back
    const mailTab = await page.context().newPage();
    await mailTab.goto(await emailedLink(invitee.email, "/verify-email"));
    await expect(mailTab.getByRole("heading", { name: "Email verified" })).toBeVisible();
    await mailTab.close();
    await page.bringToFront();
    await page.getByRole("button", { name: "I've confirmed it" }).click();

    // 4. Join: the workspace opens, with the member's role
    await page.getByRole("button", { name: "Join workspace" }).click();
    await expect(page).toHaveURL(new RegExp(`/w/${workspace.id}$`));
    await expect(page.getByRole("heading", { name: "Harbor Labs" })).toBeVisible();
    await expect(page.getByRole("button", { name: /Workspace: Harbor Labs/ })).toContainText(
      "Member",
    );

    // 5. The link again: used up
    await page.goto(invitation);
    await expect(
      page.getByRole("heading", { name: "This invitation can't be used" }),
    ).toBeVisible();
  });

  test("an existing user signs in from the invitation and joins", async ({ page }, testInfo) => {
    const owner = newAccount("owner", testInfo.workerIndex);
    const invitee = newAccount("existing", testInfo.workerIndex);
    await signUp(owner);
    await signUp(invitee);
    await verifyEmail(invitee);
    const workspace = await workspaceWithInvite(owner, "Northwind", invitee.email, "VIEWER");
    const invitation = await emailedLink(invitee.email, "/invitations/");

    await page.goto(invitation);
    await page.getByRole("link", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "Sign in to Docket" })).toBeVisible();
    await page.getByLabel("Email", { exact: true }).fill(invitee.email);
    await page.getByLabel("Password", { exact: true }).fill(invitee.password);
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect(page.getByRole("heading", { name: "Join Northwind" })).toBeVisible({
      timeout: AUTH_MS,
    });
    await page.getByRole("button", { name: "Join workspace" }).click();
    await expect(page).toHaveURL(new RegExp(`/w/${workspace.id}$`));
    await expect(page.getByText("You'll see them here once a teammate creates one.")).toBeVisible();
  });

  test("signed in as someone else: switch account, then join", async ({ page }, testInfo) => {
    const owner = newAccount("owner", testInfo.workerIndex);
    const invitee = newAccount("invitee", testInfo.workerIndex);
    const other = newAccount("other", testInfo.workerIndex);
    await signUp(owner);
    await signUp(invitee);
    await verifyEmail(invitee);
    await signUp(other);
    await verifyEmail(other);
    await workspaceWithInvite(owner, "Keel Ops", invitee.email);
    const invitation = await emailedLink(invitee.email, "/invitations/");

    // Signed in as the other account
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill(other.email);
    await page.getByLabel("Password", { exact: true }).fill(other.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "Welcome" })).toBeVisible({ timeout: AUTH_MS });

    await page.goto(invitation);
    await page.getByRole("button", { name: "Join workspace" }).click();
    await expect(
      page.getByRole("heading", { name: "This invitation is for someone else" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Sign out and use another account" }).click();

    await expect(page.getByRole("heading", { name: "Sign in to Docket" })).toBeVisible();
    await page.getByLabel("Email", { exact: true }).fill(invitee.email);
    await page.getByLabel("Password", { exact: true }).fill(invitee.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("button", { name: "Join workspace" }).click();
    await expect(page.getByRole("heading", { name: "Keel Ops" })).toBeVisible({ timeout: AUTH_MS });
  });
});
