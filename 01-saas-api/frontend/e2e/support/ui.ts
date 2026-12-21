import type { Page } from "@playwright/test";

import type { Account } from "./api";
import { expect } from "./test";
import { AUTH_MS } from "./writes";

/** Signs in through the form and waits until the app shows `landing` (a heading). */
export async function signInThroughUi(page: Page, account: Account, landing: string | RegExp) {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(account.email);
  await page.getByLabel("Password", { exact: true }).fill(account.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: landing })).toBeVisible({ timeout: AUTH_MS });
}
