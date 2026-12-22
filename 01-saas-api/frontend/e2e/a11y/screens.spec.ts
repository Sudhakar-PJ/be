import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { fakeApi, P, T, W } from "./fake-api";

/*
 * Accessibility scan (M16): every screen, light and dark, checked with axe against WCAG 2.1
 * A and AA. The API is faked with page.route, so this needs only Vite (`npm run e2e --
 * e2e/a11y`); nothing is written anywhere. Serious and critical violations fail the test;
 * every violation is printed.
 *
 * On a machine whose Playwright browser build doesn't match, point PW_CHROMIUM at a
 * chrome.exe (see NEXT_SESSION.md).
 */
if (process.env.PW_CHROMIUM) {
  test.use({ launchOptions: { executablePath: process.env.PW_CHROMIUM } });
}

const signedOut = [
  "/login",
  "/login?reason=session-ended",
  "/signup",
  "/forgot-password",
  "/reset-password?token=abc",
  "/invitations/abc",
];
const signedInScreens = [
  "/workspaces/new",
  `/w/${W}`,
  `/w/${W}/projects`,
  `/w/${W}/projects/${P}`,
  `/w/${W}/projects/${P}/board`,
  `/w/${W}/projects/${P}/about`,
  `/w/${W}/projects/${P}/tasks/${T}`,
  `/w/${W}/settings/members`,
  `/w/${W}/settings/general`,
  `/w/${W}/settings/fields`,
  `/w/${W}/settings/tokens`,
  `/w/${W}/settings/webhooks`,
  `/w/${W}/settings/trash`,
  `/w/${W}/settings/audit`,
  `/w/${W}/settings/export`,
  "/account/profile",
  "/account/security",
  "/account/activity",
];

for (const scheme of ["light", "dark"] as const) {
  for (const [signedIn, paths] of [
    [false, signedOut],
    [true, signedInScreens],
  ] as const) {
    for (const path of paths) {
      test(`${path} (${scheme})`, async ({ page }) => {
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
        await fakeApi(page, { signedIn });
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        await expect(page.locator("main")).toBeVisible();

        const results = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
          .analyze();
        for (const v of results.violations) {
          console.warn(
            `[axe] ${path} (${scheme}) ${v.impact ?? "?"} ${v.id}: ${v.help}\n` +
              v.nodes
                .map((n) => `    ${n.target.join(" ")}  ${n.failureSummary?.split("\n")[1] ?? ""}`)
                .join("\n"),
          );
        }
        const blocking = results.violations.filter(
          (v) => v.impact === "serious" || v.impact === "critical",
        );
        expect(blocking.map((v) => v.id)).toEqual([]);
      });
    }
  }
}
