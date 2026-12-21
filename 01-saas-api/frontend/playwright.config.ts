import { defineConfig, devices } from "@playwright/test";

/*
 * Two ways to run:
 * - `npm run e2e`: against the dev backend you already run on :4000 (Neon, Upstash).
 *   webServer starts only Vite. Journeys that create accounts need E2E_WRITES=1, and the
 *   ones that read emails are skipped.
 * - `npm run e2e:stack` (E2E_STACK=local): a disposable stack (e2e/stack/run.mjs) with its own
 *   Postgres, Redis, API, worker, mail catcher and Vite on :3100. Everything runs.
 */
const localStack = process.env.E2E_STACK === "local";
// E2E_PORT: when another app already holds :3000, Playwright would reuse it and test that app.
const port = process.env.E2E_PORT ?? "3000";
const baseURL = localStack ? "http://localhost:3100" : `http://localhost:${port}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL,
    trace: "on-first-retry",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: localStack
    ? {
        command: "node e2e/stack/run.mjs",
        // Ready means the API answers through Vite's proxy with its database and Redis up.
        url: `${baseURL}/api/v1/ready`,
        timeout: 180_000,
        reuseExistingServer: !process.env.CI,
        stdout: "pipe",
      }
    : {
        command: `npm run dev -- --port ${port} --strictPort`,
        url: baseURL,
        reuseExistingServer: !process.env.CI,
      },
});
