# Handoff for the next AI session (frontend)

Last updated 2026-12-21. Read this first, then `../../PROJECT-CONTEXT.md` (rules),
`FRONTEND_PLAN.md` (modules and status) and `BACKEND_GAPS.md` (backend holes). Machine-local
memory from earlier sessions may not exist on a new machine; everything it held is here.

## Start here (the first thing to do in a new session)

1. Run `git status` and `git log -3` in the repo. Everything up to M15 part 1 was committed
   in `dad529c` (docs in `9b67886`). **M16 part 1 (accessibility) is uncommitted, awaiting
   PJ's review** (see M16's status in `FRONTEND_PLAN.md`); anything else changed is someone's
   newer work, so ask PJ before touching it.
2. M13 was approved on 2026-12-21. The same day: the members' "Access tokens" tab (PJ's
   choice) and **M14 (trash, export)** were built, uncommitted, awaiting PJ's review. See
   M13's and M14's status in `FRONTEND_PLAN.md`.
3. **M15 part 1** (profile, delete account, change password, security log) was approved on
   2026-12-21. Sessions and MFA need backend fixes 1–3 (list under "Backend holes"), which
   now belong to phase 2 (rule 1): write them first in phase 2, then finish M15's sessions
   and MFA. Phase 1 continues with **M16 (hardening)**, without the parts that need a host
   decision or Docker. M16 is split into parts (its status paragraph); part 1 is built. Ask
   PJ before starting part 2 (motion audit).
4. The **backend holes** are phase 2 (see rule 1 and "Backend holes" below). Don't start
   them while phase 1 has work left, unless PJ says so.

## Where things stand

- The frontend is **Docket**, a React SPA built module by module from `FRONTEND_PLAN.md`.
- **M0–M14 and M15 part 1 approved by PJ** (with the members' tokens tab). M15's sessions
  and MFA wait for backend fixes 1–3. Each module's status paragraph in `FRONTEND_PLAN.md` says what it
  contains and how it was checked.
- **Checks on 2026-12-21 (after M16 part 1):** 569 unit tests pass (`npx vitest run`),
  typecheck, lint and `npm run build` pass; the axe scan finds nothing on 46 of 46 screens.
- **E2E not run since M9:** this machine has no Docker. M10 has a spec
  (`e2e/tests/tasks/board.spec.ts`) that has never run; M11–M15 have no E2E specs yet (write
  them, and run all with `npm run e2e:stack`, on a machine with Docker). Each module was
  checked in Chromium against a faked API instead (see the last gotcha).
- The backend (`../backend`) is done and live on Railway staging. Production waits until the
  frontend is finished (`DEPLOYMENT.md` at the repo root).

## Commit state

- Committed: M0–M9 (`4a6e280`), then M10–M13 with the docs and `BACKEND_GAPS.md`
  (`a8d9936 upto M13 and found backend holes`, 2026-12-18), then the members' tokens tab,
  M14 and M15 part 1 (`dad529c upto m15 part 1`, 2026-12-21, pushed). The tree was clean
  after it.
- PJ commits to `main` himself; never commit for him.

## What was done on 2026-12-21

- PJ approved M13 and chose an "Access tokens" tab for members in workspace settings (not
  M15: a token belongs to one workspace). Built it, then M14.
- Found: the backend never checks `members:*` token scopes (members routes refuse tokens),
  so the token form no longer offers Members; a project whose key was reused can't be
  restored (keys can't change); trash items lack task keys and parent ids; no trash paging;
  no end marker in the export. All in `BACKEND_GAPS.md`.

## What was done on 2026-12-18

- M9 approved. Built M10 (board), M11 (members, roles, invitations), M12 (workspace name,
  read-only security policies, custom fields), M13 (access tokens, webhooks with delivery
  log, shown-once secrets). PJ approved M10–M12.
- Fixed in approved code along the way: the M9 task form sent custom field values as a full
  set, but the API merges them (cleared values came back; a deleted field's key would fail
  every save). M11's invite link went through the mutation cache; it now bypasses it, like
  M13's secrets.
- Backend gaps moved from `FRONTEND_PLAN.md` to their own file, `BACKEND_GAPS.md`, grouped by
  severity.

## Backend holes (to plug when PJ has a chance)

PJ wants the gaps in `BACKEND_GAPS.md` fixed in the backend, at a time PJ picks. When PJ asks:

- This is **phase 2** (rule 1): you write the fixes yourself once phase 1 (the customer
  frontend) is done. One gap at a time, each with a test, reviewed by PJ before the next.
- Suggested order. First the three that block the rest of M15:
  - **Fix 1:** `GET /users/me` adds `hasPassword` and `mfaEnabled` (unblocks MFA). Fully
    written out in `BACKEND_GAPS.md`, "Ready to type: fix 1"; not applied yet.
  - **Fix 2:** a session id claim in the access token; `GET /users/me/sessions` marks the
    current one and "sign out others" keeps it (unblocks sessions).
  - **Fix 3:** changing the password keeps this browser signed in (new session for it).

  Then: (1) idempotency caching secrets in Redis, (2) the workspace summary counting private
  projects, (3) task list sort and board column order, (4) the expired invitation blocking
  re-invites, (5) the custom field key clash across scopes, then the request-count items
  (board endpoint, embedded relations) and the error codes.
- After each fix lands: remove the entry from `BACKEND_GAPS.md`, undo the frontend workaround
  its *Frontend:* line names (for example, send the Idempotency-Key again on token and
  webhook creates once (1) is fixed), and run the frontend tests.
- `BACKEND_RESPONSE_SCHEMAS.md` (batches 1–3, snake_case rows to camelCase) is the same kind
  of work, also phase 2.

## What's left, and the two kinds of "admin"

The customer app still needs M14–M16: workspace admin (M14), account (M15) and hardening
(M16). "Admin" means two different things in the plan. Don't mix them up:

| | Workspace admin (M11–M14) | Platform admin console |
|---|---|---|
| Who uses it | A customer's workspace OWNER or ADMIN | PJ and support staff |
| What they see | Only their own workspace | Every workspace and user |
| Separate frontend? | **No.** Pages in this app, shown only to owners and admins | **Yes.** A separate app (`apps/admin`) in the same repo, so customers never download admin code |
| New backend code? | **Mostly no.** The endpoints exist | **Yes, all of it.** None exists yet |

- **Workspace admin (M11–M14):** members, roles, invitations, custom fields, access tokens,
  webhooks, trash and export. Build these pages in this app on the existing endpoints. Known
  backend gaps, already in `BACKEND_GAPS.md`: security policies can't be changed through the
  API (show them read-only in M12), custom field definitions can't be edited (only created
  and deleted), and there is no audit-log endpoint for workspace admins.
- **Platform admin console:** the backend comes first: items AB1–AB10 in `DEPLOYMENT.md`,
  written in phase 3 (rule 1 below). They are:
  - a platform-admin identity, separate from the workspace roles, with MFA required;
  - cross-workspace reads through narrow `SECURITY DEFINER` functions or a separate
    read-only role (the runtime role can't bypass row-level security, by design);
  - `/api/v1/admin/*` routes, with every admin action audited;
  - read views, operations views and support actions.

  The console itself is described under "Admin console" in `FRONTEND_PLAN.md`.
- **Order:** see rule 1: customer frontend, then backend holes, then admin backend
  (AB1–AB10), then the admin console app.

## Rules that apply to you

1. **Backend files:** since 2026-12-21 you may write `01-saas-api/backend/` yourself (this
   project only), but **only in phase 2 and later** of the order below. Until then, don't
   touch it. The same supervision applies: one fix or item at a time, with tests, PJ
   reviews and approves, PJ commits. Follow `PROJECT-CONTEXT.md` rule 2 (raw SQL, no ORMs,
   strict TypeScript, zod, RFC 9457, pino).
   **Order (PJ, 2026-12-21):** (1) finish the customer frontend completely; (2) plug the
   backend holes in `BACKEND_GAPS.md`; (3) write the missing backend for the platform
   admin dashboard and panel (AB1–AB10); (4) build the admin frontend.
2. **Frontend files:** you write the code, one module at a time. PJ reviews and approves each
   module before the next starts. End each module with a hand-off: what was built, the checks
   and their results, problems found, and backend gaps (added to `BACKEND_GAPS.md`). Then
   ask for approval.
3. **Commits:** never commit unless PJ asks. PJ commits directly to `main` (no branches or
   PRs). A push to `main` redeploys staging once CI passes.
4. **Docs and skills:** you may edit the docs here and the skills in `.claude/skills/`. Write
   down lessons there as you go. The root `skills/` folder is for a different assistant
   (Antigravity): review it for logic only, and don't migrate it.
5. **Skills:** use the frontend skills in `.claude/skills/`. Start from
   `frontend-orchestrator`; it sends you to the others (impeccable, shadcn, forms,
   api-session, frontend-testing, playwright-e2e, break-ui, animate…) and settles conflicts
   between them.
6. **Shared databases:** ask before writing to Neon or sending email through Resend. Run
   anything that writes on the disposable local stack (below). The backend's
   `.env` (Neon, Upstash, Resend) holds secrets: never print its values.
7. **Dependencies:** pin a release at least a week old, and install with `--ignore-scripts`.
8. **Tokens:** never store a token in localStorage or sessionStorage.
9. **Processes:** stop only processes you started.

## Open items on PJ's side

- Type batch 1 of `BACKEND_RESPONSE_SCHEMAS.md` into the backend. Until it lands, responses
  are checked with temporary zod schemas in `src/lib/api/responses.ts`.
- Plug the holes in `BACKEND_GAPS.md` when there's a chance (see "Backend holes" above).
- Choose a domain and a frontend host before the first deploy.

## Daily commands (run from `01-saas-api/frontend`)

| What | Command |
|---|---|
| Install | `npm ci` |
| Dev server (needs the backend on :4000) | `npm run dev` → <http://localhost:3000> |
| Typecheck, lint, format | `npm run typecheck`, `npm run lint`, `npm run format:check` |
| Unit tests | `npx vitest run` |
| Build | `npm run build` |
| E2E on the disposable local stack | `npm run e2e:stack` (Docker: Postgres :5434, Redis :6380, API :4100, Vite :3100, mail catcher :4199) |
| Remove the stack's containers | `npm run e2e:stack:down` |
| Accessibility scan (no backend: API faked) | `E2E_PORT=3111 PW_CHROMIUM=<chrome.exe> npx playwright test e2e/a11y` (both explained under Gotchas) |

The local stack reads `../backend/.env.test` and `../backend/.env`. Both are git-ignored, so
they must be copied to a new machine by hand (see below). It never talks to Neon, Upstash or
Resend: the launcher refuses to start unless email goes to the local mail catcher.

## Gotchas learned so far (details in the skills)

- **Router search params:** validators must return every key, set to undefined when invalid.
  The router lays the validated params over the raw ones.
- **Tables:** with `table-layout: fixed`, leave hidden columns out of the DOM; don't hide
  them with CSS. Tests stub `matchMedia`, because jsdom answers for a 1024px window.
- **Playwright names:** accessible names match as substrings, so pass `exact: true` when one
  name is part of another. `Spinner` is decorative (no role); the text beside it is what's
  read.
- **Port 3000 may belong to another app.** On 2026-12-21 a Next.js dev server from another
  project held `:::3000`; Playwright saw the port answering, reused it, and the tests ran
  against that app's 404 page (and "passed"). Run with `E2E_PORT=3111` (or any free port);
  the config then starts Vite there with `--strictPort`. Check what holds a port with
  `Get-NetTCPConnection -LocalPort 3000 -State Listen`. Don't stop processes you didn't
  start.
- **PowerShell `Get-Content`/`Set-Content` without `-Encoding utf8`** reads UTF-8 as ANSI and
  garbles "·" and "…", and `-Encoding utf8` adds a byte-order mark. Edit files with the
  editor tools or Python (`open(..., encoding="utf-8", newline="")`).
- **Effects run twice on mount in dev** (StrictMode): a "skip the first run" ref is spent
  by the first run. Compare with the last value instead (`app-shell.tsx`).
- **Accessible names in jsdom** join inline elements with no space ("Workspace:Harbor
  Labs"). Put a real `{" "}` between parts of a name.
- **A focused button that turns `disabled`** drops focus to the page. For buttons that wait
  on a request, use `<Button pending>`: clicks are ignored, focus stays.
- **Field errors are linked by `Field` itself** (`useDescribedBy`): wrap a control and its
  `FieldError` in a `Field` and set `aria-invalid`; don't wire `aria-describedby` by hand
  for the error.
- **Concurrent edits:** save the merged form against the new version passed in directly.
  State set just before submitting isn't visible to that submit.
- **Rate limits:** the FREE plan allows 60 requests a minute per user. Screenshot scripts that
  reload a lot will hit it.
- **Route tree:** `routeTree.gen.ts` is regenerated by `vite build` or `npm run dev`. `npx tsr`
  fails on Node 26. `npm run build` typechecks first, so a new route file fails it until
  `npx vite build` (or the dev server) has regenerated the tree.
- **Scroll containers:** give an `overflow-x-auto` container `relative`. Visually hidden
  (`sr-only`, absolutely positioned) text inside it otherwise escapes and widens the page.
- **Board (dnd-kit):** the keyboard sensor listens on the document and measures the columns
  in the frame after pick-up. Tests fire keys at the focused element and wait for the
  announcement (`Over In review.`); jsdom tests fake `getBoundingClientRect`
  (`board.test.tsx`).
- **Show-once secrets bypass the mutation result**: the hook passes them to a `reveal`
  callback (component state) and returns the rest; the mutation cache would keep them for
  minutes. Show them with `components/secret-dialog.tsx`. Send no Idempotency-Key on a
  create that returns a secret (the API caches keyed responses, secret included).
- **Task `customFieldValues` are merged by the API**, not replaced: send only changed keys,
  `null` to clear. Never resend stored keys (a deleted field's key fails the whole save).
- **Radix Select width:** `--radix-select-trigger-width` exists only with
  `position="popper"`; the default item-aligned list grows to its longest item.
- **react-hook-form `reset()`** drops the field refs until the next render: `setFocus` right
  after it does nothing. Focus in an effect instead.
- **Cache updates reach React on a timer** (TanStack Query's notify manager): code that runs
  after `setQueryData` and expects the new render (focus, say) must wait a tick.
- **Running Vitest from Git Bash** can fail with "failed to find the runner" (paths load
  Vitest twice). Run it from PowerShell.
- **Run Prettier on changed files only.** `prettier --write <folder>` rewrites every file
  in it from CRLF to LF, and git then lists them all as modified. If that happens, `git
  checkout --` the ones with no `git diff` output.
- **MSW and broken streams:** a response body that errors becomes an empty body, so a
  connection cut mid-stream can't be faked through fetch. Test the stream code directly
  (`writeExport` in `data.test.tsx`).
- **Line endings:** with `core.autocrlf=true`, `npm run format:check` flags every file checked
  out as CRLF. CI (LF) is the reference; check changed files with `npx prettier --check
  <paths>`.
- **No backend for a look?** For screenshots, start `npm run dev` and answer `/api/v1/**`
  with Playwright's `page.route` (fixtures as in `src/test/fixtures`). Nothing is written
  anywhere. Write the script in the session's scratch folder, not the repo. On this machine
  the project's Playwright wants browser build 1259 but 1255 is installed: launch with
  `chromium.launch({ executablePath: "C:/Users/DMC/AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe" })`
  (or run `npx playwright install chromium`).
- **Secrets in tests:** after a create or rotate, check that the secret is in neither
  `queryClient.getQueryCache()` nor `getMutationCache()` states (`integrations.test.tsx`).
- **Focus after a dialog** whose opener is gone (a deleted row, a menu item, a closed form
  dialog): handle `onCloseAutoFocus`, `preventDefault()`, and focus something that stays
  (the section heading with `tabIndex={-1}`, or the "New …" button).
