# Handoff for the next AI session (frontend)

Last updated 2026-12-22. Read this first, then `../../PROJECT-CONTEXT.md` (rules),
`FRONTEND_PLAN.md` (modules and status) and `BACKEND_GAPS.md` (backend holes). Machine-local
memory from earlier sessions may not exist on a new machine; everything it held is here.

## Start here (the first thing to do in a new session)

1. Run `git status` and `git log -3`. PJ committed everything up to and including phase 2
   (all backend gaps fixed, 2026-12-22). Anything changed since is someone's newer work, so
   ask PJ before touching it.
2. **First job: fix one flaky backend test.** PJ pushed phase 2 (2026-12-22) and reported:
   frontend lint OK, and one failure in the backend integration suite (29 files, 209 of 210
   passed):
   `backend/tests/integration/sprint1-identity.test.ts` › "verifies email via
   outbox-dispatched token and blocks replay attacks", line 97: `expected 200 to be 400`.
   - **Cause (a test bug, not the app):** signup and the resend each send a verification
     email. The test takes `sent[0]` as the signup's (old) token, but the worker can deliver
     the two emails in either order. When the resend's email arrives first, `sent[0]` holds
     the *new*, valid token, so the "stale token" check gets 200. It also failed this way
     once on 2026-12-21, and passed on reruns.
   - **Fix:** don't rely on arrival order. For example, tell the two tokens apart by trying
     each: exactly one must verify (200) and the other must then fail (400). Or wait until
     the signup email has arrived *before* calling resend, so the order is fixed. Rerun the
     file several times (`npx vitest run tests/integration/sprint1-identity.test.ts` in
     `backend/`, test DB on :5433) and then the full backend suite.
3. **Then fix the frontend failures PJ reported (2026-12-22, after the push).**
   `npx vitest run`: 581 of 583 passed. `npm run e2e:stack -- --reporter=line`: 70 of 72
   passed. Frontend lint OK. So 4 failing frontend tests, from 3 causes (the e2e pair is one
   screen in light and dark). Diagnosed but not fixed (the session ran out of tokens):
   - **Unit, `src/features/members/members.test.tsx` › invitations › "sends an invitation,
     lists it, and offers the link once"** (line 378: "Invitation sent to sam@example.com"
     never appears). Cause: phase 2 made the backend's create-invitation answer the same
     shape as list items (`id, email, role, status, invitedBy, expiresAt, createdAt`, no
     `tenantId`), and `invitationCreatedResponse` in `src/lib/api/responses.ts` now
     requires that shape. The test's MSW handler for
     `POST */api/v1/tenants/:id/invitations` (around line 116) still answers the old shape
     (`tenantId`, no `invitedBy`/`createdAt`), so parsing fails. Fix the **test data**:
     drop `tenantId`, add `invitedBy: ME` and `createdAt`. Check `e2e/a11y/fake-api.ts`
     and any other mock of that POST for the same.
   - **E2E, `e2e/a11y/screens.spec.ts` › `/w/…/settings/members` (light and dark)**: axe
     "serious" `label-content-name-mismatch`. Cause: the **Resend** button added in phase 2
     (`src/features/members/invitations.tsx` ~line 319) has visible text "Resend" but
     `aria-label="Send the invitation to {email} again"`, which doesn't contain "Resend"
     (WCAG 2.5.3, label in name). Fix the **app**: e.g.
     ``aria-label={`Resend the invitation to ${invitation.email}`}``, and update the two
     lookups in `members.test.tsx` (~lines 479 and 488) to the new name.
   - **Unit, `src/features/integrations/integrations.test.tsx` › webhooks › "rotates the
     secret after confirming, and deletes"** (line 532: focus is on `<body>`, not the
     "Webhooks" h2). Known: it failed before phase 2 too, only on the Linux machine, so
     probably timing (focus moved before the list re-renders, or the dialog's focus
     return wins). Investigate; fix the app's focus handling if a real user would lose
     focus, otherwise the test's wait.
   - Then rerun all three: `npx vitest run`, `npm run e2e:stack -- --reporter=line`, and
     the backend `sprint1-identity` file; report to PJ before starting the follow-ups.
4. **Then: the frontend follow-ups of phase 2** (list under "Phase 2: backend gaps"). They
   finish M15 (sessions, MFA, email change) and use the new endpoints. Ask PJ which first.
5. M16 part 7 (security headers) still waits for PJ's frontend host choice.

## Where things stand

- The frontend is **Docket**, a React SPA built module by module from `FRONTEND_PLAN.md`.
- **M0–M14, M15 part 1 and M16 parts 1–6 approved by PJ.** M15's sessions and MFA screens
  are now unblocked (backend fixes 1–3 landed) but not built.
- **Phase 2 (backend gaps) is done:** `BACKEND_GAPS.md` has no open entries.
- **Last checks (2026-12-22):** backend 330/330 tests, typecheck, eslint clean. Frontend
  typecheck clean after regenerating `schema.d.ts`; frontend lint, unit and E2E were handed
  to PJ to run (see "Start here").
- The backend (`../backend`) is live on Railway staging. A push runs `npm run migrate:up`
  first, which applies the new migrations 031–033. Production waits until the frontend is
  finished (`DEPLOYMENT.md` at the repo root).

## Commit state

- Everything through phase 2 committed by PJ (2026-12-22). PJ commits to `main` himself;
  never commit for him.

## What was done on 2026-12-22 (phase 2: backend gaps)

PJ: "fix all the gaps", no review stops. Done, each with integration tests:

- Account: `/users/me` has `hasPassword`, `mfaEnabled`; access tokens carry `sid`, sessions
  list marks `current`, "sign out others" keeps this one; a password change keeps this
  browser signed in (returns a new access token + cookie); refresh returns `user`.
- Email change: `POST /users/me/email` (re-auth, 202 `{pendingEmail}`) emails a link to
  `/confirm-email-change?token=`; `POST /auth/email-change/confirm`. Migration 033.
- Workspace: owner-only `PATCH /tenants/{id}/security` (enforce2fa, ssoRequired,
  allowedSsoDomains, membersCanCreateTokens; 409 `POLICY_WOULD_LOCK_YOU_OUT`), member token
  policy (403 `MEMBER_TOKENS_DISABLED`, migration 031), members can leave
  (DELETE own membership), invitation resend, 409s for already-member / already-pending,
  `GET /tenants/{id}/audit-logs`, camelCase everywhere (no `token_hash`).
- Projects: `GET /projects?status=&q=`; archived projects refuse new tasks
  (`PROJECT_ARCHIVED`).
- Tasks: `sort` (newest, oldest, priority, dueDate, updated, board), multi-value filters
  (comma list or repeated), `includeTotal=true` → `pageInfo.total`, board order
  (`boardPlacement {above, below}`, 409 `BOARD_ORDER_CHANGED`, migration 032),
  `GET /tasks/board?projectId=` (all columns in one request), relations embed `otherTask`.
- Custom fields: `PATCH /custom-fields/{id}` (409 `CUSTOM_FIELD_OPTION_IN_USE`), key clash
  across scopes `CUSTOM_FIELD_KEY_TAKEN`.
- Trash: items carry project key/name, task number, parent; keyset paging; restore under a
  new key. Export ends with `{"type":"end","counts":{…}}`.
- Tokens and webhooks: idempotent creates don't cache secrets (replay → 409
  `IDEMPOTENT_REPLAY_SECRET_WITHHELD`); viewers can revoke their own tokens; webhook URL
  errors `WEBHOOK_URL_NOT_PUBLIC` / `INVALID_WEBHOOK_URL`.
- Rate limits: reads and writes have separate per-plan budgets (FREE 300 reads/min).
- Readiness 503 is RFC 9457 (`NOT_READY`). SSO: with `OIDC_CALLBACK_REDIRECT=true` the
  callback 303s to `${APP_BASE_URL}/sso/callback#status=signed-in|mfaToken=…|error=CODE`
  (new env setting, default false; set it on staging when the frontend page exists).
- API contract: every route's success body is in the OpenAPI document
  (`backend/src/docs/wire-schemas.ts`, strict), and `tests/integration/contract.test.ts`
  calls every route and parses the real answer with it (fails if a route is missed).
  Frontend `schema.d.ts` regenerated; `lib/api/types.ts` aliases now come from
  `components["schemas"]["Task"]`; snake_case fallbacks removed from `responses.ts` and the
  test fixtures (`test/fixtures/*`, `e2e/a11y/fake-api.ts`, members/settings tests).
- Note: `BACKEND_RESPONSE_SCHEMAS.md` said Claude writes no backend code (rule 1); PJ's
  explicit "fix all the gaps" overrode that for phase 2.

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

## Phase 2: backend gaps (done) and the frontend follow-ups

All fixed (previous section). The frontend doesn't use most of the new endpoints yet. To do,
in phase 1 style (module status in `FRONTEND_PLAN.md`, tests, PJ reviews):

- **M15 rest:** sessions list (mark current, sign out one/others), MFA (setup, enable,
  backup codes, disable, `/auth/mfa/verify` at sign-in), email change + the public
  `/confirm-email-change` page.
- **SSO:** `/sso/callback` page reading the fragment; then set `OIDC_CALLBACK_REDIRECT=true`.
  Update `BACKEND_INTEGRATION_NOTES.md` §7 (still says SSO waits on the backend).
- **Workspace settings:** editable security policies, member token switch, audit-log page,
  invitation resend (done) and leave workspace (done), custom field edit.
- **Tasks:** use `GET /tasks/board` and `boardPlacement` on drops; sort menu, multi-select
  filters, total count; relations show `otherTask` without extra requests.
- **Projects:** status filter and search (project picker in "New field" too).
- **Trash:** paging, show task keys/parents. **Export:** check the end marker.
- **Remaining frontend workarounds** named by the old gap entries: send `Idempotency-Key`
  again on token and webhook creates (handle `IDEMPOTENT_REPLAY_SECRET_WITHHELD`).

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

- **Linux machine (`/mnt/recovery/be`, 2026-12-21):** `node_modules` was stale (no
  `@dnd-kit/core`, no `@axe-core/playwright`), which looked like typecheck, lint and test
  failures. Run `npm ci --ignore-scripts` first. Playwright's Chromium 1259 is installed here,
  so no `PW_CHROMIUM` is needed. Docker is installed; if its service is stopped, `sudo systemctl start docker` (PJ's call).
- **Measuring the bundle without an analyzer:** `npx vite build --sourcemap --outDir <scratch>`,
  then attribute each chunk's bytes to its sources through the map. Rolldown names a shared
  chunk after one of its modules (the "task-filters" chunk held the create-task form), so
  check what a chunk contains before trusting its name.
- **A lazily loaded form inside a Radix dialog** mounts after the dialog's open-focus has
  run: give its first field `autoFocus`, and have tests wait for the form
  (`findByLabelText`) before typing.
- **Lighthouse on signed-in pages:** Lighthouse can't attach to a browser Playwright
  launched (it hangs). Start Chromium yourself with `--remote-debugging-port`, sign in
  through Playwright's `connectOverCDP`, disconnect, then run Lighthouse with `--port` and
  `--disable-storage-reset`. Give each run its own `X-Forwarded-For` (`--extra-headers`)
  and its own user, or the rate limits show up as console errors. Mobile blocking time
  varies a lot between identical runs: compare medians of three.
- **Open test failure (2026-12-21, Linux):** `integrations.test.tsx` › webhooks › "rotates
  the secret after confirming, and deletes" fails every time here: after the delete, focus
  is on `<body>`, not the "Webhooks" heading. It fails on `bafe361` too (not caused by M16
  part 2) and passed on the Windows machine, so it is timing- or environment-dependent.
  Not investigated yet.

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
