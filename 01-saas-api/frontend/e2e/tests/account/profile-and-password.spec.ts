import { request } from "@playwright/test";

import { createWorkspace, newAccount, signUp } from "../../support/api";
import { clientIpHeader, expect, test } from "../../support/test";
import { signInThroughUi } from "../../support/ui";
import { BASE_URL, requireWrites } from "../../support/writes";

test.describe("Account", () => {
  requireWrites();

  test("name-password-and-log", async ({ page }, testInfo) => {
    const user = newAccount("account", testInfo.workerIndex);
    await signUp(user);
    await createWorkspace(user, "Harbor Labs");
    await signInThroughUi(page, user, "Harbor Labs");

    // 1. Your account from the user menu, rename, save.
    await page.getByRole("button", { name: new RegExp(user.fullName) }).click();
    await page.getByRole("menuitem", { name: "Your account" }).click();
    await page.getByLabel("Name", { exact: true }).fill("E2E Renamed");
    await page.getByRole("button", { name: "Save name" }).click();
    await expect(page.getByText("Name saved")).toBeVisible();
    await expect(page.getByRole("button", { name: /E2E Renamed/ })).toBeVisible();

    // 2. Security: a wrong current password.
    await page.goto("/account/security");
    await page.getByLabel("Current password").fill("not-my-password");
    await page.getByLabel("New password").fill(`${user.password}-2`);
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page.getByText("That isn't your current password")).toBeVisible();
    await expect(page).toHaveURL(/\/account\/security$/);

    // 3. Security: the right current password and a new one. Another device signed in
    //    before the change is signed out; this browser stays signed in.
    const api = await request.newContext({
      baseURL: BASE_URL,
      extraHTTPHeaders: clientIpHeader(user.email),
    });
    const otherDevice = await api.post("/api/v1/auth/login", {
      data: { email: user.email, password: user.password },
    });
    expect(otherDevice.status()).toBe(200);
    const otherToken = ((await otherDevice.json()) as { data: { accessToken: string } }).data
      .accessToken;

    await page.getByLabel("Current password").fill(user.password);
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(
      page.getByText("Password changed. Your other devices were signed out."),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/account\/security$/);
    await expect(page.getByLabel("Current password")).toHaveValue("");

    const otherAfter = await api.get("/api/v1/users/me", {
      headers: { Authorization: `Bearer ${otherToken}` },
    });
    expect(otherAfter.status()).toBe(401);

    // 4. Still signed in after a reload (the new refresh cookie works); the old password
    //    is refused and the new one accepted.
    await page.reload();
    await expect(page.getByRole("heading", { name: "Password" })).toBeVisible();
    const old = await api.post("/api/v1/auth/login", {
      data: { email: user.email, password: user.password },
    });
    expect(old.status()).toBe(401);
    const fresh = await api.post("/api/v1/auth/login", {
      data: { email: user.email, password: `${user.password}-2` },
    });
    expect(fresh.status()).toBe(200);
    await api.dispose();

    // 5. Activity.
    await page.goto("/account/activity");
    const log = page.getByRole("list", { name: "Security log" });
    await expect(log.getByText("Password changed")).toBeVisible();
    await expect(log.getByText("Signed in").first()).toBeVisible();
  });
});
