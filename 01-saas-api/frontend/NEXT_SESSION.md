# Handoff for the next AI session (frontend)

Last updated 2026-12-18, end of day. Read this first, then `../../PROJECT-CONTEXT.md` (rules;
its section 6, "begin with milestone 5.7b", is historical: the backend is complete),
`FRONTEND_PLAN.md` (modules and status) and `BACKEND_GAPS.md` (backend holes). Machine-local
memory from earlier sessions may not exist on a new machine; everything it held is here.

## Start here (the first thing to do in a new session)

1. Run `git status` in the repo. If M10–M13 (list under "Commit state") are still
   uncommitted, don't commit them; PJ does. If files are missing, stop and ask PJ.
2. **M13 is awaiting PJ's review.** Ask PJ to approve it, and to answer M13's open question:
   should members get a page for their own access tokens (an "Access tokens" tab open to
   members showing only their own, or part of M15 account)? The default until PJ answers is
   no page (tokens stay in admin settings).
3. When PJ approves, start **M14 (workspace admin: data: trash with restore, workspace
   export)** as another tab in the settings layout
   (`src/routes/_app/w/$workspaceId/settings.tsx`; the tab strip is `SettingsNav`). Read
   M14's entry in `FRONTEND_PLAN.md`, then the backend's `trash` module and export route
   (read only), as in earlier modules. Don't start it until PJ says so.
4. PJ also wants the **backend holes plugged when there's a chance** (see "Backend holes"
   below). If PJ asks for that instead of M14, follow that section.

## Where things stand

- The frontend is **Docket**, a React SPA built module by module from `FRONTEND_PLAN.md`.
- **M0–M12 approved by PJ. M13 (workspace admin: integrations: access tokens, webhooks) built
  and awaiting review.** Each module's status paragraph in `FRONTEND_PLAN.md` says what it
  contains and how it was checked.
- **Checks at end of day:** 522 unit tests pass (`npx vitest run`), typecheck, lint and
  `npm run build` pass.
- **E2E not run since M9:** this machine has no Docker. M10 has a spec
  (`e2e/tests/tasks/board.spec.ts`) that has never run; M11–M13 have no E2E specs yet (write
  them, and run all with `npm run e2e:stack`, on a machine with Docker). Each module was
  checked in Chromium against a faked API instead (see the last gotcha).
- The backend (`../backend`) is done and live on Railway staging. Production waits until the
  frontend is finished (`DEPLOYMENT.md` at the repo root).

## Commit state

- Committed: M0–M9 (`4a6e280 frontend upto m9`).
- **Not committed** (PJ commits to `main`): everything from M10 to M13 plus the docs:
  - M10 board: `src/features/tasks/{task-board,board-card,move-task,task-format}.ts(x)`,
    `board.test.tsx`, `routes/.../projects/$projectId/board.tsx`,
    `e2e/tests/tasks/board.spec.ts`, `@dnd-kit/core` in `package.json`.
  - M11 people: `src/features/members/`, `routes/.../settings.tsx`, `routes/.../settings/`.
  - M12 configuration: `src/features/settings/`; fix to `src/features/tasks/task-form.ts`
    (custom values sent as a diff).
  - M13 integrations: `src/features/integrations/`, `src/components/secret-dialog.tsx`.
  - Shared: `src/lib/api/{responses,query-keys}.ts`, `routeTree.gen.ts`, sidebar, docs
    (`FRONTEND_PLAN.md`, `BACKEND_GAPS.md`, this file, `PRODUCT.md`) and `.claude/skills/`.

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

- Rule 1 still holds: **PJ types the backend code.** Read the backend files involved, explain
  the fix, and give snippets (code plus a test) in chat, one gap at a time.
- Suggested order: (1) idempotency caching secrets in Redis, (2) the workspace summary
  counting private projects, (3) task list sort and board column order, (4) the expired
  invitation blocking re-invites, (5) the custom field key clash across scopes, then the
  request-count items (board endpoint, embedded relations) and the error codes.
- After each fix lands: remove the entry from `BACKEND_GAPS.md`, undo the frontend workaround
  its *Frontend:* line names (for example, send the Idempotency-Key again on token and
  webhook creates once (1) is fixed), and run the frontend tests.
- `BACKEND_RESPONSE_SCHEMAS.md` (batches 1–3, snake_case rows to camelCase) is the same kind
  of work and also PJ's to type.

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
  which PJ types (rule 1 below). They are:
  - a platform-admin identity, separate from the workspace roles, with MFA required;
  - cross-workspace reads through narrow `SECURITY DEFINER` functions or a separate
    read-only role (the runtime role can't bypass row-level security, by design);
  - `/api/v1/admin/*` routes, with every admin action audited;
  - read views, operations views and support actions.

  The console itself is described under "Admin console" in `FRONTEND_PLAN.md`.
- **Order:** finish M10–M16 and get the customer app onto staging. Then the admin backend
  (AB1–AB10, ideally before production). Then the admin console app.

## Rules that apply to you

1. **Backend files:** never write or change anything in `01-saas-api/backend/`. Explain, and
   give snippets in chat for PJ to type. (One exception happened: `RESEND_BASE_URL`, at PJ's
   explicit request. It doesn't extend to anything else.)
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

- Review and approve M13, answer its question (members' own tokens), and commit M10–M13.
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

The local stack reads `../backend/.env.test` and `../backend/.env`. Both are git-ignored, so
they must be copied to a new machine by hand (see below). It never talks to Neon, Upstash or
Resend: the launcher refuses to start unless email goes to the local mail catcher.

## Gotchas learned so far (details in the skills)

- **Router search params:** validators must return every key, set to undefined when invalid.
  The router lays the validated params over the raw ones.
- **Tables:** with `table-layout: fixed`, leave hidden columns out of the DOM; don't hide
  them with CSS. Tests stub `matchMedia`, because jsdom answers for a 1024px window.
- **Playwright names:** accessible names match as substrings, so pass `exact: true` when one
  name is part of another. Spinners also have `role="status"`.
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
