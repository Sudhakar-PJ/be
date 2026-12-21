---
name: playwright-e2e
description: Browser checks and the committed end-to-end suite for the frontend. Use when checking a module in a real browser during development (Playwright MCP), when planning, writing, running or fixing @playwright/test specs, setting up playwright.config.ts, login/auth fixtures, MFA (TOTP) flows or test data seeding, or when an E2E test fails or flakes.
---

# Playwright: dev checks and the E2E suite

Two jobs, two tools:

| Job | Tool |
|---|---|
| Claude checking its own work while building a module | **Playwright MCP** (`mcp__playwright__*`) against the Vite dev server |
| The committed regression suite, run locally and in CI | **`@playwright/test`** in TypeScript, in `01-saas-api/frontend/e2e/` |

Python Playwright scripts (the global `webapp-testing` skill) are not used in this project.

## 1. Checking a module during development

Before calling a module done, drive it in a real browser:

1. Backend running locally (port 4000) and `npm run dev` (Vite on port 3000).
2. `browser_navigate` to the screen; `browser_snapshot` to read the accessibility tree (roles,
   names, states): this is the primary check, and it shows unlabeled controls immediately.
3. Walk the module's main flow with `browser_click` / `browser_type` / `browser_fill_form`
   using the snapshot's refs.
4. `browser_console_messages`: no errors or React warnings.
5. `browser_network_requests`: the expected calls, headers (`X-Tenant-ID`,
   `Idempotency-Key`, `If-Match`), no duplicate refreshes, no unexpected 4xx/5xx.
6. `browser_take_screenshot` of the key states (light and dark, and 320 px wide via
   `browser_resize`) to show the user in the module review.

Use the UI to sign in (a dedicated dev account), not injected tokens.

## 2. The suite: layout and config

```
e2e/
  fixtures.ts           test.extend: worker-scoped account + login, seeded workspace, page
  seed.spec.ts          lands in the signed-in app; the starting point every scenario assumes
  specs/<feature>.plan.md
  tests/<group>/<scenario>.spec.ts
  support/api.ts        direct API helpers for seeding/cleanup (fetch, no UI)
  support/totp.ts       TOTP code generation for MFA flows
playwright.config.ts
```

`playwright.config.ts` essentials:

```ts
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  use: { baseURL: "http://localhost:3000", trace: "on-first-retry" },
  webServer: {
    command: "npm run dev",           // or `npm run preview` against a build in CI
    url: "http://localhost:3000",
    reuseExistingServer: !process.env.CI,
  },
});
```

The backend (and its Postgres/Redis) must already be running; `webServer` starts only the
frontend. In CI, start the backend stack in an earlier job step.

## 3. Auth in tests: one login per worker

The refresh token is single-use and rotates. Two browser contexts restoring the same saved
cookie replay it, and the backend answers `TOKEN_REUSE_DETECTED` and revokes the session for
every context. Credential endpoints are also limited to 20 requests/min per IP. So:

- Each **worker** creates its own account (or uses its own pre-seeded one) and logs in once,
  through the API, in a **worker-scoped fixture**. Each test then gets a fresh context
  carrying that worker's cookie and signs in by loading the app (boot refresh).
- **Never** share one `storageState` file across workers or reuse it across runs, and never
  inject tokens into localStorage (the app doesn't use web storage for tokens).
- Because each test context refreshes on load, two tests in the same worker must not run at
  the same time with the same cookie; Playwright runs one test per worker at a time, which
  is what makes this safe.
- `storageState` files contain a live refresh cookie: they are secrets. Write them under
  `e2e/.auth/` and gitignore it.

Code shape: [references/fixtures.md](references/fixtures.md).

## 4. Writing tests: plan → generate → heal

1. **Plan.** Write `e2e/specs/<feature>.plan.md`: one paragraph on the feature, then numbered
   scenarios, each with a kebab-case name, its file path, the seed, user-level steps and
   `- expect:` outcomes. Cover the happy path, validation, permission-denied, empty states
   and the backend error codes the screen handles. Each scenario starts from the seed's
   fresh state; scenarios never depend on each other.
2. **Generate.** For each scenario, walk the steps in the browser (Playwright MCP, starting
   from the seed state) to confirm the real roles and names, then write the test:
   - one test per file; path, describe name and test name verbatim from the plan;
   - a `// N. <step text>` comment before each step's actions;
   - import `test`/`expect` from `../fixtures`.
   Run each new test once.
3. **Heal.** Fix failures one at a time: rerun the single test, inspect it
   (`npx playwright test <file>:<line> --debug`, the trace viewer, or the MCP browser),
   update the locator/assertion/step, rerun until green. If the fix changes user-visible
   behaviour, update the plan. If it's unclear whether the app or the test is wrong, **stop
   and ask the user** with the scenario id, the plan lines that no longer match, and what the app
   actually does. Mark a test `test.fixme()` (with a comment linking the user's decision) only after
   the user confirms the app is wrong.

## 5. Locators and waiting

- Locators by role and accessible name first (`getByRole('button', { name: 'Create
  project' })`), then `getByLabel`, then `getByTestId`. No CSS or XPath selectors.
- Assert with web-first matchers that wait on their own: `toBeVisible`, `toHaveText`,
  `toHaveValue`, `toBeChecked`, `toHaveURL`, `toMatchAriaSnapshot` (partial snapshots, regex
  for unstable values).
- Wait for what the user waits for: a visible element, a URL, or a specific response
  (`page.waitForResponse(r => r.url().includes('/api/v1/tasks') && r.ok())`). Never
  `waitForLoadState('networkidle')`, never `waitForTimeout`.
- When a locator would need text that the element itself displays and asserts, assert with
  `toBeVisible` on a role/label locator instead.
- Accessible names match as substrings in Playwright: "Title" also finds "New subtask title".
  Pass `exact: true` there. (Testing Library matches whole names already and has no `exact`
  on `getByRole`.)
- `role="status"` is also on every `Spinner`: find a status message by its text, not by
  `getByRole('status')` alone.
- Concurrency: open the second "tab" with `context.newPage()` (same session cookie), save
  there, then save in the first; check the outcome through the API (`getTask`).
- Board drags: a mouse drag needs `page.mouse` moves in steps (dnd-kit starts after 8 px). A
  keyboard drag ignores an arrow pressed in the frame after pick-up: after each key, wait for
  the announcement (`expect(page.getByText("Over In review.")).toBeAttached()`), not a
  timeout. ("Picked up…" is replaced at once by "Over <column>.")
- Toasts stack in the bottom-right corner over the page, and Sonner pauses them while the
  pointer rests on them. A click on a control under them (a row's "More actions" after a few
  saves) then waits forever. Open row menus and pick items by keyboard
  (`locator.press("Enter")`), as `tests/members/manage.spec.ts` does.
- A sheet or dialog named after its content (the task sheet: "API-1 <title>") changes name
  when that content is saved: match the part that stays (`/Rotate JWT signing keys/`), not
  the whole name.
- An API login in the test (`page.request.post('/api/v1/auth/login')`) leaves the refresh
  cookie in the browser: the app starts signed in, so don't then expect the login form.

## 6. Test data

- **Prefer the local stack** (`npm run e2e:stack`) for anything that writes: its database is
  disposable and it runs everything. Against the dev backend (`npm run e2e`):
- **Journeys that create data run only with `E2E_WRITES=1`** (`e2e/support/writes.ts`,
  `requireWrites()` at the top of the describe). The local backend's `.env` points at the
  Neon database and sends mail through Resend, so an unguarded run would write there. Ask
  the user before running with `E2E_WRITES=1`. Read-only journeys (like the signed-out
  smoke test) run without it.
- Account emails use `@example.com` (`newAccount()` in `support/api.ts`), a domain reserved
  for examples, so a sent message can never reach a real inbox.
- Seed through the API (`support/api.ts`), not the UI: create the workspace, projects and tasks
  a scenario needs in a fixture, and delete them afterwards (or give each worker its own
  workspace and delete the workspace at worker teardown).
- Names include the worker index and a run id so parallel runs never collide.
- Email-link flows (verify, reset, invite) run on the local stack (`npm run e2e:stack`,
  `e2e/stack/README.md`): its mail catcher keeps every email the backend sends, and
  `emailedLink(address, path)` in `support/mail.ts` returns the newest matching link. Mark
  such tests with `requireMail()` at describe level, never inside a test (it calls
  `describe.configure`). Never scrape a real inbox.
- Specs import `test`/`expect` from `e2e/support/test.ts`, not `@playwright/test`. On the local
  stack it gives each test (and each setup account) its own `X-Forwarded-For` client IP, so the
  backend's credential limit (20 a minute per IP) applies per test, as for real users. Never
  sent to the dev backend.
- MFA flows: generate codes from the TOTP secret returned at setup
  ([references/fixtures.md](references/fixtures.md#totp)).
- SSO (OIDC) is not tested end to end until the open backend item in Notes §7 is settled.

## 7. What the suite covers

The main journeys, not every branch (branches belong in `frontend-testing`): sign up → verify
→ create workspace; sign in with and without MFA; session survives reload and a second tab;
invite → accept; create project → create task → edit → conflict; board drag; trash and restore;
PAT and webhook creation (secret shown once); sign out clears everything.
