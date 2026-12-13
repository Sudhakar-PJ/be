import { expect, test } from "../../support/test";

test.describe("Signed out", () => {
  test("an app page sends you to sign in, through the real API", async ({ page }) => {
    // 1. Open an app page; the session boot asks the API (through the dev proxy) for a session
    const refresh = page.waitForResponse((r) => r.url().endsWith("/api/v1/auth/refresh"));
    await page.goto("/blocked?requires=sso");
    expect((await refresh).status()).toBe(401);

    // 2. With no session, the sign-in page opens and remembers where you were going
    await expect(page.getByRole("heading", { name: "Sign in to Docket" })).toBeVisible();
    await expect(page).toHaveURL(/\/login\?returnTo=%2Fblocked%3Frequires%3Dsso$/);

    // 3. A plain sign-out is not a "session ended" notice
    await expect(page.getByText("Your session ended")).toHaveCount(0);
  });
});
