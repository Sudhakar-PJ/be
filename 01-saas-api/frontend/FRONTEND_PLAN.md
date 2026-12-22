# Frontend plan (React + Vite SPA + TypeScript)

Module-by-module plan for the customer web app, and later the internal admin console.
Backend behaviour the UI must handle is in `BACKEND_INTEGRATION_NOTES.md`; the skills Claude
follows are in `.claude/skills/` (see `SKILLS_REFACTOR.md`). Production deploy waits until
this is done (see `DEPLOYMENT.md`).

## How we work

- **Claude builds, PJ reviews.** One module at a time. Claude starts a module only after PJ
  approves the previous one.
- **Each module ends with a review hand-off:** what was built, how to try it (commands, URLs,
  test accounts), screenshots from the Playwright browser, test results (typecheck, lint,
  unit, and E2E where the module has journeys), and any open questions. PJ reviews, asks for
  changes, and commits.
- **Each module's "Done when" list is the acceptance check.** A box is ticked only when it's
  verified, not when the code is written.
- **The skills are the rulebook** (tokens, motion, density, forms, session handling,
  security). If PJ corrects a design choice, `learn-taste` records it in `DESIGN.md` so it
  sticks.

## Decisions

- [x] ~~Framework: Next.js (App Router)~~ (2026-12-06) → **React + Vite SPA + TypeScript,
      TanStack Router** (2026-12-09). Everything behind login renders in the browser anyway
      (access token in memory), so server rendering bought little; a static SPA is simpler to
      host and to lock down with a strict CSP. React over Vue/Svelte/Solid for its libraries and
      because the design and performance skills target React.
- [x] ~~pnpm monorepo~~ → **single app** in `01-saas-api/frontend/` (2026-12-09). Keep
      `src/lib/api/` and `src/components/ui/` free of app-specific code so they can move to
      `packages/` when the admin app starts.
- [x] **Client app first**, admin console later (2026-12-09).
- [x] **Claude builds the frontend under PJ's review** (2026-12-09; `PROJECT-CONTEXT.md` Rule 1).
- [x] **Skills:** 19 project skills in `.claude/skills/`, decisions D1–D14 in `SKILLS_REFACTOR.md`
      (shadcn on Radix, no GSAP, Playwright MCP for checks, dnd-kit for the board, …).
- [x] **Local only for now** (2026-12-09). Vite runs on port **3000** (matches the backend's
      default `CORS_ORIGIN` and `APP_BASE_URL`), proxying `/api` to the local API on 4000.
      Never call the Railway URL from `localhost`: that's cross-site and refresh breaks.
- [x] Admin: workspace admin settings live **in the main app**; the internal platform console
      is a **separate app in the same repo** (see "Admin console" below).
- [x] Logs and metrics: **Grafana** for raw logs/metrics/traces; the admin console links into
      it rather than re-implementing a log viewer.
- [x] **Product name: Docket** (2026-12-12; no trademark check yet).
- [x] **Visual direction: Ledger** (2026-12-12), picked from three prototypes (Ledger, Studio,
      Standard): IBM Plex Sans/Mono, cool slate + ink blue, compact 36px rows, the status rail
      and version stamp as the signature. Recorded in `.impeccable/surfaces/product-ui.md`,
      documented in `DESIGN.md`, tokens in `src/index.css`.
- [x] **Modal scrims tinted, no backdrop blur** (2026-12-12): shadcn's black + blur overlay
      replaced by an `--overlay` token.
- [ ] Domain name → _______ (needed before the first deploy, not before local work)
- [ ] Frontend host → _______ (static hosting: Cloudflare Pages, Netlify or Vercel)
- [x] Error tracking (Sentry or none) → **none for now** (PJ, 2026-12-21); decided again at the
  production move (`DEPLOYMENT.md`, step P7)
- [ ] How E2E tests read email-link tokens (test DB helper or dev mail sink) → decide in M4

## Why the domain matters before deploying

The refresh cookie is `SameSite=Strict` with path `/api/v1/auth`. Browsers only send it when
the page and the API are the **same site**. `*.up.railway.app`, `*.vercel.app` and
`*.pages.dev` are on the public suffix list, so a frontend there calling the Railway API is
cross-site: login works, but every refresh fails and users are logged out after 15 minutes.
Buy a domain (~$10/year) and serve `app.<domain>` and `api.<domain>`. Locally this doesn't
matter: `localhost` on different ports is the same site.

## Stack

| Concern | Choice |
|---|---|
| Build | Vite, TypeScript strict |
| Routing | TanStack Router (file-based routes, typed search params for filters/sort/tabs) |
| Server state | TanStack Query (keys start with the tenant ID; cleared on sign-out and workspace switch) |
| API client | `openapi-typescript` + `openapi-fetch`, types generated from the backend's `/openapi.json` |
| UI | Tailwind CSS v4 + shadcn/ui on Radix, Sonner toasts, Motion only where CSS can't do it |
| Forms | react-hook-form + zod, server `errors[]` mapped onto fields |
| Drag and drop | dnd-kit (board) |
| Tests | Vitest + Testing Library + MSW; Playwright (`@playwright/test`) for end-to-end |

## Backend gaps

Moved to [`BACKEND_GAPS.md`](BACKEND_GAPS.md), grouped by severity. Add new ones there at the
end of each module.

**Phase 2 done (2026-12-22):** every gap was fixed in the backend and `BACKEND_GAPS.md` has no
open entries. The frontend work the fixes make possible (M15 sessions/MFA/email change, SSO
callback page, policies, board endpoint, sorts and filters, audit log, trash paging) is listed
under "Phase 2" in `NEXT_SESSION.md`.

**Phase 2 follow-ups built (2026-12-22, committed by PJ):** all of that list, by five
parallel agents, plus a public `GET /auth/oidc` providers endpoint (backend) and SSO buttons on
sign-in and sign-up. Details and open questions in `NEXT_SESSION.md`; new gaps they found are
in `BACKEND_GAPS.md`.

---

## Modules

### M0. Project setup
Vite + React + TS strict; ESLint + Prettier; Tailwind v4; `shadcn init` on Radix; TanStack
Router + Query; Vitest + Testing Library + MSW; Playwright config with `webServer`;
`npm run gen:api` generating types from the local API's `/openapi.json` (generated file
committed); dev server on 3000 proxying `/api` to 4000; CI job (lint, typecheck, unit tests,
build), path-filtered to `frontend/`.
**Done when:** `dev`, `build`, `typecheck`, `lint`, `test` all pass; a placeholder page loads
through the proxy and shows the API health check; CI runs on a frontend-only change.

### M1. Design foundations
Claude proposes 2–3 visual directions as throwaway prototypes (same sample screens: task
table, sidebar, a dialog) and **PJ picks one**. Then: the UI font, colour tokens with status
pairs and contrast check, motion tokens, radius/spacing/density, light and dark mode,
`DESIGN.md`, and the base shadcn components the app needs. A dev-only `/dev/ui` page shows
every component and state.
**Done when:** PJ has chosen the direction; tokens pass the contrast gate in light and dark;
`/dev/ui` shows all base components; no raw palette classes in the code.

### M2. API client and session (no screens)
Typed API client (cookies included, Bearer token, `X-Tenant-ID`, correlation IDs,
`isApiProblem`); session manager (token in memory, refresh before expiry, one refresh shared
by all requests and all tabs, refresh on page load); central error handling (forced sign-out
codes, retry once on `TOKEN_EXPIRED`, 429 `Retry-After`, 503 backoff, workspace-policy 403s);
Query client conventions.
**Done when:** unit tests pass for: ten parallel 401s → exactly one refresh; two tabs → one
refresh; every forced-sign-out code; `AUTH_REVOCATION_UNAVAILABLE` doesn't sign out;
`INVALID_CREDENTIALS` during re-auth isn't treated as an expired session.

### M3. App shell
Layout (sidebar, top bar, workspace slot), route tree with signed-in/signed-out guards and
safe return URLs, error boundary, toasts with a copyable correlation ID, loading/empty/error
building blocks, "session ended" screen, "workspace requires MFA/SSO" screens. Keep
the first-load bundle small: the M1 build's entry chunk is about 145 kB gzipped, so split
what the first screen doesn't need (toasts, overlays, the router devtools if added) into
lazy chunks and record the entry size. *(M3: 154.6 → 126.4 kB gzipped after moving Sonner
and Radix Tooltip out of the entry; the rest is React DOM, the router, Query and `cn`.)*
**Done when:** signed-out users land on login with a return URL; a forced sign-out from any
call lands on "session ended"; error toasts show the correlation ID; keyboard navigation
and focus rings work across the shell.

### M4. Authentication
Sign up, sign in, MFA step (TOTP or backup code, all lock/used states), sign out,
`/verify-email` page and "verify your email" banner with resend, forgot and reset password.
Email-link tokens removed from the URL after reading. First Playwright journeys (each worker
logs in once through the API).
**Done when:** all flows work against the local API; every error code in the notes (§3–5)
shows the right message; E2E passes for sign-up → verify → sign in → sign out, and MFA
sign-in. **Decide:** how E2E reads email tokens.
*(M4 status: every flow and error code is covered by component tests against the real router
and session (36 tests). The journeys that create accounts (sign in → reload → sign out, wrong
password, sign up, MFA sign-in) run only with `E2E_WRITES=1`, because the local backend
writes to the Neon database and sends mail through Resend; approved and passing twice on
2026-12-12 against the local backend. Each run creates 4 `e2e-…@example.com` accounts. The
emailed-link step of sign-up → verify is `test.fixme` until the decision below.
Auth responses are checked at runtime by the temporary `src/lib/api/responses.ts` until
batch 1 of BACKEND_RESPONSE_SCHEMAS.md lands.)*
**Decided (2026-12-12): local Postgres plus a mail catcher.** `npm run e2e:stack` runs a
disposable stack (`e2e/stack/`: Docker Postgres and Redis, the backend's API and worker, a
Resend-compatible mail catcher, Vite on :3100). The backend's `RESEND_BASE_URL` setting
(added 2026-12-13 by Claude at PJ's request, an exception to the backend rule) points its
Resend transport at the catcher; production refuses it. All 8 journeys, both email ones
included, pass in about 16 s, three runs back to back. Each test presents its own client IP
(`e2e/support/test.ts`), so the credential rate limit applies per test.

### M5. Workspaces
Create workspace, workspace switcher, `/w/$workspaceId/…` routes, active workspace sent as
`X-Tenant-ID`, `TENANT_ACCESS_DENIED` removes it from the switcher, role available to the
UI (hide what the role can't do; refetch the role after `INSUFFICIENT_PERMISSIONS`).
**Done when:** switching workspaces clears the previous workspace's cached data; a removed
member is moved to another workspace cleanly; VIEWER sees no edit actions.
**Status (2026-12-13): built, awaiting review.** Switcher, create form (short name follows the
name until edited), `/w/$workspaceId` overview, last-used workspace reopened from Home,
`permissionsFor(role)` + `<Can>` for later modules. `/tenants/{id}` routes take the workspace
from the path, so they send no `X-Tenant-ID` (the spec forbids it there). Leaving a workspace
drops its cache; `TENANT_ACCESS_DENIED` drops it from the switcher and forgets it as last-used;
`INSUFFICIENT_PERMISSIONS` refetches the role. No edit actions exist yet (they arrive in M7),
so "VIEWER sees no edit actions" is covered by `<Can>`, its tests and the viewer copy.
Checks: 341 unit tests; E2E on the local stack, including create → switch → reopen last.

### M6. Invitation acceptance
`/invitations/$token`: public preview → sign in/up → verify email → accept, with every
outcome (`EMAIL_NOT_VERIFIED`, `INVITATION_EMAIL_MISMATCH`, expired/revoked/used).
**Done when:** E2E covers new user and existing user accepting; each error state has a
clear next step.
**Status (2026-12-13): built, awaiting review.** `/invitations/$token` sits outside both
guards. Signed out: the preview (workspace, role, inviter, expiry) with Create account and
Sign in, both returning here. Signed in: Join workspace, which opens the workspace.
Unconfirmed email: asks for it first, with resend; the account refetches when the tab
regains focus. Different account: sign out and back to sign-in, returning here. Expired,
withdrawn or used: says so and what to do. The token stays in the path (and the return URL)
across those steps; joining replaces that history entry, and the preview's cache key is a
one-way fingerprint, never the token. Checks: 13 unit tests; E2E on the local stack for a new
user (sign up, confirm in another tab, join), an existing user, and a switched account.
Also fixed: M5's route guards had pulled zod into the first-load bundle (127.0 → 155.9 kB
gzip); they now load the workspace API on demand (128.0 kB).

### M7. Projects
Project list, create (with `Idempotency-Key`), detail, edit, archive/unarchive, delete
(type-to-confirm), visibility and lead (only admins or the lead: `PROJECT_LEAD_REQUIRED`),
PRIVATE projects return 404 for non-members.
**Done when:** a double-clicked create makes one project; `PROJECT_KEY_ALREADY_EXISTS` shows
inline; break-ui pass on the list.
**Status (2026-12-13): built, awaiting review.** `/w/$workspaceId/projects` (table: key,
name, lead, status, created; 50 a page with "Show more"; archived rows muted and marked,
private ones locked) and `/w/$workspaceId/projects/$projectId` (details, members, actions).
Create: the key follows the name until edited, one Idempotency-Key per dialog opening,
retried on `IDEMPOTENCY_IN_FLIGHT` with the same key. Edit sends only what changed;
visibility and lead are locked for members who don't lead the project. Archive has an Undo
toast; delete asks for the key and lands on the list. Admins add and remove project members.
Checks: 24 unit tests; E2E on the local stack (double-click create makes one project, taken
key inline, edit, archive and undo, delete). break-ui: worst-case names, keys, leads and 55
projects render without page overflow at 320–1440 px; fixed dialogs that ran off short
screens and an unbounded description field.

### M8. Task list
Dense task table: filters (status, assignee incl. me/unassigned, custom fields), debounced
search, sort, keyset infinite scroll, all filters in the URL, create task.
**Done when:** filters survive reload and sharing the URL; 10k-task fixtures scroll
smoothly; break-ui pass (long titles, empty, error, 320px, 200% zoom, dark).
**Status (2026-12-13): built, awaiting review.** A project opens on its **Tasks** tab
(`/w/$workspaceId/projects/$projectId`); its details moved to **About** (`…/about`). Table:
ID (key-number), title with type tag, status rail, priority, assignee, due (overdue marked,
also for screen readers), estimate; 36px rows, sticky header, 100 tasks a page fetched 30
rows before the end, only on-screen rows rendered (`@tanstack/react-virtual` 3.14.32,
pinned to a release over a week old). Filters (status, priority, type, assignee incl. me
and unassigned, dropdown and multi-select custom fields) and a search that waits 300 ms are
all in the URL, with removable chips and Clear all; bad URL values are dropped. Columns give
way below 1280/1024/640 px; on phones the ID leads the title, the status shows its rail and
the filters fold behind one button. New task dialog: type, status, priority, assignee, due
(end of that day, local time), estimate, description and the project's custom fields
(required ones checked first); one Idempotency-Key per opening. **No sort** (backend gap).
Found and fixed on the way: the router lays validated search params over the raw ones, so
validators must return every key (also fixed in login, signup, forgot-password, blocked and
the email-link pages, where only harmless values could slip through); the shell's main area
grew to fit wide content (`min-w-0` on `SidebarInset`).
Checks: 421 unit tests (19 for tasks); E2E on the local stack (filters in the URL survive a
reload and a shared link, search, Clear all, a double-clicked create makes one task);
break-ui with 10,000 tasks and worst-case data at 320–1440 px, 200% zoom, light and dark:
no page overflow; production build scrolls at 60 fps (p95 frame 19 ms; fast wheel flicks
max 33 ms), about 40 rows in the DOM.

### M9. Task detail
Side sheet from the list, plus a full page for deep links
(`/projects/$projectId/tasks/$taskId?workspace=`, used by emails). Edit with version/If-Match
and a **conflict view** on 409/412 (show both, let the user choose); subtasks; relations
(with hierarchy errors inline); custom field values; activity; delete with undo toast.
**Done when:** a concurrent edit in another tab produces the conflict view, never a silent
overwrite; the email deep link opens the right workspace and task.

**Status (2026-12-13): approved 2026-12-18.** A title in the list opens the task in a side
sheet (`?task=` in the URL, so Back closes it and the link can be shared; the row is marked);
"Open as page" goes to `/w/$workspaceId/projects/$projectId/tasks/$taskId`. The email link
`/projects/$projectId/tasks/$taskId?workspace=` redirects there (the workspace guard checks
membership; signed out, sign-in returns to it; a link without a valid workspace goes home with
a message). One form for title, description, status, priority, type, assignee, parent (task
picker), due date, estimate, logged hours and custom fields; Save sends only the changed
fields with `If-Match: "v{version}"` (custom fields as the whole set, keeping keys the form
doesn't know). Viewers and archived projects get it read-only. **Conflict view:** on
412/409, a fresh GET and a three-way merge (what you loaded, yours, theirs): changes only one
side made are kept, fields both changed get a Yours/Theirs choice (yours by default), and
"Save with my changes" saves the merge against the new version; "Discard my changes" shows
theirs. A save from elsewhere while the form is untouched just updates it; while edited, a
notice says saving will show both versions. Hierarchy errors land on their field
(`OPEN_SUBTASKS_EXIST` on status, `INVALID_ISSUE_TYPE_CHANGE` on type, parent errors on
parent). Subtasks with progress and a one-line add (Idempotency-Key per subtask); linked
tasks read from this task's side (Blocks / Blocked by / Duplicated by), with an inline
message for a blocking loop or a duplicate link; activity as sentences with "Show older";
admins move a task to the trash with an Undo toast (restore). Custom field inputs are now
one shared component (create dialog and detail).
Checks: 454 unit tests (18 new: merge logic, and the detail against an in-memory API —
If-Match and changed fields only, the conflict view both ways, hierarchy errors, custom
fields, subtasks, links, viewer, trash and Undo, a missing task, both email links); E2E on
the local stack, 15/15 and the task journeys 3× in a row: two tabs editing one task produce
the conflict view and the merge is saved on top of the other tab's version (checked through
the API); subtask, blocked parent, link; email link → right workspace and task; trash with
Undo. Worst-case data (255-character mixed-script title, unbroken words, long custom field
names, five options) at 1440/375/320 px, light and dark: no overflow.

### M10. Board
Columns by status, drag between columns with dnd-kit (optimistic, rolled back on error),
keyboard moving, same filters as the list.
**Done when:** drag and keyboard moves both work; a failed move snaps back with a toast;
motion follows `animate` (no bounce, short); E2E covers a move.

**Status (2026-12-18): approved 2026-12-18.** A **Board** tab beside List (M8's "Tasks"
tab, renamed) and About (`/w/$workspaceId/projects/$projectId/board`); the tabs carry the
filters across. Six columns,
one per status, each its own list (newest first, 100 at a time, "Show more"), with the list's
filters except status (the columns are the statuses). Cards: ID, type tag, title (three lines
at most), priority, due date (overdue marked), assignee initials; a click opens the task in
the side sheet, as in the list. Moving (`@dnd-kit/core` 6.3.1): mouse after 8 px of travel,
touch after a 200 ms press, keyboard on the title link (Space picks up, left and right arrows
change column, Space drops, Escape cancels; Enter still opens the task), with screen reader
announcements in Docket's words. A move shows at once and saves only `status` with
`If-Match`; nothing else is refetched (6 list requests per board load, none per move). If the
save is refused the card goes back and a toast says why (open subtasks in the detail's words);
on 412, if the other save left the status alone the move is retried on the new version,
otherwise the card goes where the other person put it, with a toast. Focus follows a
keyboard-moved card to its new column. Viewers and archived projects can open cards, not move
them. Motion: the lifted copy follows the pointer with a raised shadow; a pointer drop settles
in 200 ms ease-out; keyboard drops and reduced motion don't animate. A refused move returns
without animation (the toast explains); `animate` asks for a short return transition, left
out because the card changes column (it would need a FLIP across lists).
Found and fixed on the way: visually hidden text in off-screen columns stretched the page to
2,057 px (absolute elements escape an unpositioned scroll container); a card redrawn in its
new column lost keyboard focus.
Checks: 466 unit tests (7 for the board: columns and filters, keyboard move with If-Match and
no refetch, Escape, a refused move, 412 retried, 412 moved elsewhere, viewer). In a real
browser (Chromium, API faked with Playwright routes, nothing written): mouse drag, keyboard
moves including one that scrolls the board to Canceled, the refused move, Enter opening the
sheet, light and dark, worst-case data (255-character mixed-script and unbroken titles, long
names, 130 tasks in a column) at 1440/375/320 px with no page overflow, reduced motion. **Not
run:** the E2E journey `e2e/tests/tasks/board.spec.ts` (mouse move, keyboard move, refused
move, each checked through the API) needs the local Docker stack, and Docker isn't installed
on this machine. Touch drag not tried on a real phone.

### M11. Workspace admin: people
Members and roles, remove member, transfer ownership, invitations (send, list, revoke),
project members.
**Done when:** OWNER/ADMIN only; the sole-owner and self-demotion cases show clear messages.

**Status (2026-12-18): approved by PJ 2026-12-18.** **Settings** in the sidebar for owners and
admins (`/w/$workspaceId/settings`, which opens Members; M12–M14 add their pages under it).
Members and viewers who open the URL are told only owners and admins can. The Members page:
- **Invitations** first (the frequent task): email and role (Admin, Member, Viewer; owners
  are made from members), with the address checked against the members first. After a send,
  "Copy invite link" is offered once for an email that doesn't arrive: the token lives in
  component state only, never the query cache (checked by a test, which also checks the
  list's token hash isn't kept). Pending invitations with inviter, role and expiry, and
  Withdraw (one already used or expired just leaves the list, with a note).
- **Members**: name, email, joined, role. Owners change a role from the row (at once, with a
  toast); making someone an owner, lowering your own role, removing someone, leaving and
  transferring ownership ask first, in plain words about what changes. The only owner who
  tries to lower their role or leave is told why not and what to do (no button to try);
  `LAST_OWNER_REQUIRED` from the server (another owner left meanwhile) shows the same words.
  After a change to your own role the role is refetched, so the page shows what you can do
  now; leaving drops the workspace from the app and goes home. Admins see the list
  read-only, with a line saying only owners change roles.
- Project members were done in M7 (a project's About tab).
Checks: 486 unit tests (13 for members: role change, sole owner both ways, self-demotion and
its refetch, last-owner race, make owner, remove, transfer, leave, admin view, member
blocked, invite with link and cache check, already a member, pending conflict, withdraw and
already used). In Chromium with a faked API: owner, admin and member views; light and dark;
1440, 375 and 320 px with 44 members, a 67-character name and a 100-character email: no page
overflow. Found and fixed there: the Send button sat 4 px off the inputs, and focus was lost
after a send (now back on Email). No E2E journey for this module: it needs Docker.

### M12. Workspace admin: configuration
Workspace name; custom field definitions (create, delete; no edit, backend gap); security
policies shown **read-only** (backend gap).
**Done when:** custom fields created here appear in task forms and filters.

**Status (2026-12-18): approved by PJ 2026-12-18.** Settings now has tabs: Members, General,
Custom fields (owners and admins; the M11 layout checks the role).
- **General:** rename the workspace (2–100 characters). The sidebar, switcher and page
  titles show the new name at once. **Security** shows two-factor and single sign-on as On or
  Off, with what each means for members, read-only ("These can't be changed in the app yet").
- **Custom fields:** every field in the workspace, grouped "All projects" then "Only in
  <project>": name, key, type, options (first five, then "and N more"), Required. **New
  field**: name, key (follows the name until edited), type, which projects it applies to,
  options for dropdown and multi-select (one per line, up to 100, each once), Required.
  The form refuses a key that another field on the same tasks already uses, across scopes
  (the API only checks within one; see `BACKEND_GAPS.md`). **Delete** asks first, and says that
  values stay stored with the tasks. Creating or deleting refreshes every project's fields,
  so task forms and filters change without a reload (tested: a field made in settings shows
  as a filter on a project page that had already loaded its fields).
- **Fixed in M9's task form:** the API *merges* `customFieldValues` into what a task holds
  (`custom_field_values || $new`). The form sent the whole set, keeping stored keys it didn't
  know and leaving cleared ones out. So a cleared value came back, and once a field is
  deleted (possible from M12 on) every custom-field edit on a task that still had its value
  failed with `UNKNOWN_CUSTOM_FIELD`. Now only changed fields go, a cleared one as `null`.
Checks: 502 unit tests (9 new for settings, 2 task-form tests updated for the merge). In
Chromium with a faked API: light and dark at 1440, 375 and 320 px with an 89-character
workspace name, a 50-character field name and key, 100 long options and a field whose
project is in the trash: no page overflow. Found and fixed there: focus fell to the page
after a delete (now the section heading), a short key broke mid-word, and the project picker
spilled out of the dialog with a long project name (now as wide as the field, names wrap).
No E2E journey: it needs Docker.

### M13. Workspace admin: integrations
Access tokens (scopes; raw token shown once), webhooks (https-only URL check, secret shown
once, delivery log, rotate secret, edit, delete, "URL must be public" for failing deliveries).
**Done when:** shown-once secrets never land in the query cache or logs and are cleared when
the dialog closes; the user must confirm they saved them.

**Status (2026-12-18): approved 2026-12-21.** Two more settings tabs, **Access tokens** and
**Webhooks** (owners and admins).
- **Access tokens:** everyone's tokens (admins see all), newest first: name, preview, access
  in words ("Tasks: read and write · Projects: read", or "Full access"), who made it,
  created, last used, expiry; Revoked and Expired marked. **New token**: name, expiry (30 or
  90 days, 1 year, never), full access or per area (tasks, projects, members, webhooks: no
  access, read, read and write). **Revoke** asks first, naming whose token it is.
- **Webhooks:** URL, events, Active or Paused, and a warning once deliveries fail ("The last
  3 deliveries failed. It pauses after 10 in a row"; "Paused after 10 failed deliveries in a
  row… then resume"). **New / Edit** (URL and events; edit sends only what changed),
  **Pause / Resume**, **Rotate signing secret** (asks first: the old one stops at once),
  **Delete**, and **Deliveries**: a side sheet with status, event, attempt, time, duration,
  the error, and the payload. A delivery blocked because the URL resolved to a private
  address says "The URL must be public". The URL field refuses non-https, localhost,
  `.local`/`.internal` names and private IP literals before sending; the API's own refusal
  lands on the same field.
- **Shown-once secrets** (raw token, signing secret on create and rotate) appear in one
  dialog (`components/secret-dialog.tsx`): Copy, and "Done" only after "I've saved it";
  Escape and outside clicks don't close it. The secret goes from the response straight into
  that dialog's state: not the query cache, and not the mutation's result either (the
  mutation cache keeps results for minutes). Tests check both caches after each secret.
  M11's invite link now works the same way (it went through the mutation result).
- **No Idempotency-Key** on token and webhook creates, on purpose: the API caches a keyed
  response for 24 hours, secret included (backend gap below). The button is disabled while
  the request runs instead.
- **Members' own tokens** (PJ's decision, 2026-12-21, added after M13's approval): members
  get Settings in the sidebar with one tab, **Access tokens**, listing only their own (the
  API filters by role) without "made by", and New token offers only Tasks and Projects
  (members can't manage webhooks). The other settings pages say "Only owners and admins can
  open this page"; `/settings` sends members to their tokens. Viewers still can't open
  settings. Routes members may open are marked `staticData.openToMembers`. Tokens belong to
  one workspace, which is why this lives in workspace settings and not in M15's account
  pages. Found on the way: the backend never checks the `members:*` scopes, so the form no
  longer offers a Members area to anyone (`BACKEND_GAPS.md`). 3 new unit tests. Seen in
  Chromium with a faked API (light and dark, 1440 and 320 px) with M14.
Checks: 522 unit tests (8 new; the invite test now checks the mutation cache too). In
Chromium with a faked API: light and dark at 1440, 375 and 320 px with a long token name, a
220-character webhook URL and every event: no page overflow, no console errors. The secret
dialog stayed open on Escape, Copy put the secret on the clipboard, and after Done the
secret was in neither the page nor the URL and focus was back on "New token" / "New
webhook". Found and fixed there: on narrow screens a webhook's buttons squeezed its URL into
a sliver (actions now go under it), and the open settings tab could be scrolled out of view.
No E2E journey: it needs Docker.

### M14. Workspace admin: data
Trash with restore (parent-deleted and key-conflict cases), workspace export download
(gzip NDJSON streamed to a file; a cut-off file reported as failed).
**Done when:** restoring a task whose project is deleted links to the project; a large
export downloads without loading it into memory.

**Status (2026-12-21): approved.** Two more settings tabs: **Trash** (owners and
admins) and **Export** (shown to owners only; an admin who opens it is told it's the
owner's).
- **Trash:** the API's 100 most recently deleted projects and tasks, newest first: title,
  "Project, with 3 tasks" or "Task in Website", deleted and "kept until" dates. A project's
  tasks deleted with it (same timestamp) fold into its row and come back with it. A task
  deleted *before* its project was shows **Restore its project first**, which moves focus
  to the project's row instead of failing. **Restore** then a toast with **Open** (the
  project, or the task's page); focus goes to the heading as the row disappears. Refusals
  in words: parent task still deleted, project key taken by another project (keys can't be
  changed: backend gap), already gone. At 100 items a note says older ones are hidden.
- **Export:** one button. In Chromium it asks where to save first, then streams straight
  into that file (File System Access API) with a live byte count and **Stop export**; a
  failure or stop aborts the write, so no partial file is left. Other browsers build the
  file in memory and download it at the end. The API sends gzip with `Content-Encoding:
  gzip`, so the browser has already unzipped it: the file is plain `.ndjson`
  (`harbor-labs-export-2026-12-21.ndjson`). A stream that breaks, or ends mid-line, is
  reported as "The export didn't finish… Nothing was saved".
Checks: 543 unit tests (11 new; `writeExport` is tested on its own for a broken connection,
because MSW turns an erroring body into an empty one). In Chromium with a faked API: trash
and export at 1440, 375 and 320 px, light and dark, with a 90-character project name, an
unbroken 80-character word and non-Latin text: no overflow, no console errors; "Restore its
project first" focused the project row; a 2,000-line export downloaded whole. Fixed there:
that link repeated the project's long name (now short), and "deleted … deleted for good"
read twice (now "kept until"). Not seen: the save picker itself (headless Chromium can't
show it; the test stubs it). No E2E journey: it needs Docker.

### M15. Account
Profile; change password; sessions/devices with revoke (one, all others); security log
with paging; MFA setup, disable and backup codes, behind the re-auth dialog; delete account
(blocked while sole owner of a workspace).
**Done when:** re-auth wrong password shows in the dialog and never signs out; changing the
password signs out other sessions; backup codes are shown once with "I saved them".

**Status (2026-12-22): part 1 approved. Rest built and committed by PJ:** a Sessions tab (this browser first, sign out one or all others), two-step verification on Security (setup, backup codes shown once, new codes, turn off; SSO accounts re-auth through "Sign in again"), email change on Profile plus the public `/confirm-email-change` page. Earlier status: PJ's
decision: build what the API supports now, and add **Sessions** and **MFA** (setup,
disable, backup codes) once backend fixes 1–3 land (`BACKEND_GAPS.md`, "M15").
`/account`, opened from the user menu ("Your account"), with three tabs:
- **Profile:** name (saved to the `me` cache, so the sidebar updates; workspace data
  refetches for member lists); email read-only (no API to change it). Timezone and locale
  left out: nothing in the app uses them yet.
- **Delete account** (on Profile): a dialog that needs your email typed and, for password
  accounts, your password. A wrong password shows on the field and keeps you signed in.
  "Only owner of a workspace" lists the workspaces you own, each linking to its Members page.
  An SSO account that signed in over 10 minutes ago is asked to sign in again. After deleting:
  sign-in page with "Your account was deleted".
- **Security:** change password (current, new; same-as-current refused). A wrong current
  password shows on its field, never a sign-out. On success the API signs out every session,
  this one included, so the app signs out and shows "Password changed" on sign-in. SSO-only
  accounts (`hasPassword: false`, from backend fix 1) see that there's no password to change.
- **Activity:** the security log in words ("Sign-in failed: wrong password", with a warning
  icon), device ("Chrome on Windows") and IP, newest first, "Load older".
Checks: 563 unit tests (10 new). In Chromium with a faked API, light and dark at 1440 and
320 px, with a 75-character email, IPv6 addresses and an event type the app doesn't know:
no overflow, no console errors. Fixed there: an unknown event type didn't wrap and pushed
past the time column (the time now goes under the text on narrow screens), and the delete
dialog's refusal also raised an error toast. Not done yet: sessions, MFA, the shared re-auth
dialog (it arrives with MFA; delete account asks for the password itself).

### M16. Hardening
Production CSP and security headers (host config), accessibility pass
(web-design-guidelines), `motion-audit` review, bundle size and route splitting check,
Lighthouse, full E2E journey suite in CI against the local API, error tracking decision.
**Done when:** no critical a11y or security findings; E2E green in CI; production build
served with the headers.

**Status (2026-12-21): part 1 (accessibility) approved and committed (`bafe361`). Part 2
(motion audit) approved. Part 3 (bundle size, route splitting) approved. Part 4 (E2E specs and CI job) approved.
Part 5 (Lighthouse) approved. Part 6 (error tracking) decided: none for now, revisited at the
production move. Part 7 (security headers) waits for the frontend host.** Split into parts,
each approved on its own: (1) accessibility; (2) motion audit; (3) bundle size and route
splitting; (4) E2E specs for M10–M15 plus the CI job (written here, run where there is
Docker); (5) Lighthouse; (6) error tracking (PJ decides); (7) security headers, once PJ picks
a host.

Part 1, checked with an axe scan (`e2e/a11y/screens.spec.ts`: 23 screens, light and dark,
WCAG 2.1 A/AA, API faked with `page.route`) and a code review against the web interface
guidelines:
- **Names match what's on screen** (WCAG 2.5.3): the workspace switcher and user menu had
  `aria-label`s that hid their visible text. The scan's only failures, on every signed-in
  screen.
- **Field errors are read with their field**: `Field` gives its `FieldError` an id, and
  `Input`, `Textarea` and `SelectTrigger` add it to `aria-describedby` while invalid
  (`useDescribedBy` in `components/ui/field.tsx`). Every form gets it, no form code changed.
- **Each page names the tab** (`useDocumentTitle`: "Members · Docket", "Sign in to Docket").
- **Reduced motion**: one global rule makes transitions and animations instant; spinners
  still turn.
- **Focus**: the skip link lands on the page title; focus rings are full strength and not
  clipped in the tab strips. Focus is kept when a row disappears (member, project member,
  link, filter chip) or a save conflict replaces the form, and a wrong password in "Delete
  account" puts the cursor back in it. `Button` has a `pending` state: clicks are ignored
  but the button keeps focus (a focused button that turns `disabled` drops focus to the
  page). The "focus the heading after navigation" effect no longer fires on load in dev
  (StrictMode runs effects twice).
- **Announcements**: "Saved" and "Someone else saved this task" stay mounted, so they're
  announced; task search says how many results; the export announces start and end, not
  every 64 KB; loading placeholders say "Loading tasks…". `Spinner` is decorative now (it
  had `role="status"`, which added "Loading" to every button that showed one).
- **Names**: the task sheet is named after its task ("API-12 Rotate keys"); a link's remove
  button names the linked task; delivery badges say delivered or failed in words; the
  payload box scrolls from the keyboard; virtualised task table rows carry their position
  (`aria-rowindex`).
- **Losing work**: closing the task sheet, Back, or a link with unsaved edits asks first
  ("Discard your changes?", `components/forms/unsaved-changes-guard.tsx`, TanStack Router's
  `useBlocker`; closing the tab gets the browser's prompt). Form dialogs no longer close on
  a click outside (Esc, Cancel and × still do). Removing a project member has Undo.
- **Small**: copy buttons say when the browser refuses the clipboard; menu items that open
  a dialog end in "…"; hours use the reader's locale; curly quotes; placeholders that show
  an exact format (an email, a URL, a backup code) lose the "…".

Part 2, the motion audit (`motion-audit` skill, audit mode, against the `animate` skill):
seven findings, each a plan in `docs/motion-plans/` (README there lists them and what was
cleared), all applied. Buttons name their transition properties, so the focus ring no longer
fades in on Tab; the sidebar collapses instantly (it animated width linearly, also from
Ctrl/⌘+B, re-laying out the page every frame); the route tab underlines and the MFA code
boxes no longer animate; sheet and backdrop open in 250ms and close in 200ms on `ease-sheet`;
tooltips enter in 125ms on `ease-out` and close at once; Badge and Tabs lost unused
transitions. Checks: typecheck, lint, 568 of 569 unit tests (the one failure is older, see
`NEXT_SESSION.md`), axe 46 of 46 clean, and timings measured in Chromium on `/dev/ui`.
The sidebar and route tabs were checked in code only (no transition classes left).

Part 3, bundle size and route splitting (`vercel-react-best-practices`). Routes were already
split (`autoCodeSplitting`) and preloaded on intent; dnd-kit loads only with the board and the
virtualiser only with the list. Measured by building with source maps and attributing bytes
to packages (no analyzer installed), and by walking each route's static imports:
- **Entry (every page): 127 kB gzipped**, nearly all framework: react-dom, TanStack Router
  and Query, and `cn` (shadcn's clsx + tailwind-merge replacement, from npm, about
  tailwind-merge's size). Sign-in loads 55 kB more, half of it zod.
- **Fixed:** the task list and board loaded the task editor and the "New task" form (with
  react-hook-form) up front. `TaskDetail` now loads lazily in the task sheet
  (`task-sheet.tsx`), and the create form moved to `create-task-form.tsx`, loaded by the
  dialog. Both preload when a task link or the "New task" button is pointed at or focused;
  the task's data request starts with the sheet (its title's `useTask`), so there's no
  waterfall. The form's Title has `autoFocus`, because it mounts after the dialog has
  opened. Task list: 128.8 → 93.7 kB beyond the entry; board: 132.1 → 97.3 kB (−27%).
- **Left as is:** zod (27 kB gzipped, on every page through the response schemas and
  forms). `zod/mini` would be smaller but means rewriting every schema; reconsider with the
  backend response schemas (phase 2). The dev-only `/dev/ui` page ships as an unreachable
  chunk (its `beforeLoad` refuses outside dev); excluding it would make the committed
  `routeTree.gen.ts` differ between dev and build.

Checks: typecheck, lint, 570 of 571 unit tests (the webhook failure predates this; the
"New task" helper now waits for the form and checks Title has focus), axe 46 of 46 clean,
and a Playwright run on the production build (`vite preview`, faked API): the list loads
neither chunk, hover starts the editor download, the sheet opens with the editor, and the
form focuses Title, also with its chunk delayed 800ms ("Loading the form…" shows first).

Part 4, E2E specs for M10–M15 and the CI job (`playwright-e2e`). Plans in `e2e/specs/`
(one per feature) and ten new specs, one per scenario: members (role change, invite and
withdraw, remove; what admins and members may open), workspace settings (rename, read-only
policies, a custom field from creation to the task form to deletion), access tokens (shown
once, then used against the API: 200, and 401 after revoking), webhooks (https check, secret
shown once, pause and resume, rotate, deliveries, delete), trash and restore, export (the
downloaded file parses line by line), account (rename, password change with the old password
refused, security log, delete). New helpers: `addMember`, `projectsStatusWithToken`
(`support/api.ts`), `signInThroughUi` (`support/ui.ts`). `e2e/stack/run.mjs` no longer needs
the git-ignored `backend/.env.test` and `.env`, so CI can run the stack; the frontend
workflow has an `e2e` job (after the checks: throwaway JWT keys, Chromium, `npm run
e2e:stack`, traces and stack logs kept on failure) and now also runs on backend changes.
First run on the local stack (Linux, Docker): 70 of 72. Healed: the trash spec expected a
heading where the task page shows a Title field; the task-detail conflict test (unrun since
M16 part 1 named the sheet after its task) lost its sheet when the title was saved. One flake:
toasts covering a row's menu button (the pointer on them pauses them): row menus are now
opened by keyboard. Then 72 of 72 on two full runs in a row, and the changed specs 12 of 12
over three repeats. The CI job itself runs on PJ's next push.

Part 5, Lighthouse 13.8.0 (installed in a scratch folder, not the project) on the production
build (`vite preview`) against the local stack's API, signed in, with a seeded project of 40
tasks. Mobile is Lighthouse's default slow phone (4× CPU, throttled network):

| Page | Perf mobile / desktop | Accessibility | Best practices | CLS mobile |
|---|---|---|---|---|
| Sign in | 100 / 100 | 100 | 96 | 0 |
| Overview | 90 / 100 | 100 | 100 | 0.162 |
| Task list | 84 / 100 | 100 | 100 (96 desktop) | 0.161 |
| Board | 81 / 98 | 100 | 100 | 0.161 |
| Members | 78 / 99 | 100 | 100 | 0.009 |
| Account | 90 / 100 | 100 | 100 | 0.161 |

- **Layout shift (the one real finding):** on a fresh load the "Confirm your email" banner
  arrives with `GET /users/me` after the page painted and pushes it down 141 px (measured:
  `#main` from y=48 to y=189). Every new user sees it until they confirm. Cause and backend
  fix in `BACKEND_GAPS.md` (the refresh returns no user). **Fixed (PJ's choice):** the
  `_app` guard loads the user (`meQuery`, `staleTime: "static"`) before signed-in pages
  draw; navigation uses the cached copy. Costs one round trip on a fresh load until the
  backend fix lands. After, over three runs: CLS at most 0.011 on every page (was 0.16),
  phone LCP 0.9–1.0 s (was 2.2–2.9 s: the late banner had been the largest paint), desktop
  100 on every page. Phone medians: sign-in 99, overview 98, tasks 93, members 90, account
  83, board 78.
- **Blocking time on the slow phone is noisy here:** the same page ranged 295–1,052 ms
  (tasks) and 209–698 ms (account) across identical runs. The entry chunk's start-up is
  most of it (937 ms of script at 4× CPU). The board has the highest median (971 ms, 40
  draggable cards): worth a separate look, not caused by the fix.
- **Best practices 96:** console errors that aren't app bugs: the start-up session check's
  401 when signed out, and (first audit only) 429s from loading 12 pages as one user in a
  minute.

Checks after the fix: typecheck, lint, 570 of 571 unit tests (the older webhook failure),
E2E 72 of 72, axe 46 of 46.

Not done, on purpose: Undo for withdrawing an invitation (a new one sends a new email) and
for removing a link (adding it back is one step).

Checks: 569 unit tests (3 new: field errors, the unsaved-changes prompt, page titles in two
existing tests), typecheck, lint, build; axe: 46 of 46 scans clean, no violation of any
impact; screenshots in light and dark at 1440 and 320px of the skip link, focused title and
tab, the task sheet and the discard prompt.

### Later (not scheduled)
- ~~SSO~~ built 2026-12-22 (buttons on sign-in and sign-up from `GET /auth/oidc`, `/sso/callback`), committed by PJ.
- **Deploy:** domain, frontend host, `CORS_ORIGIN`/`APP_BASE_URL` on the backend, E2E against
  staging. Then production (`DEPLOYMENT.md`).
- **Landing/pricing page**, if wanted (marketing skills get installed then).
- **Admin console** (below).

---

## Admin console (internal, separate app: after M16)

Two different "admins":

| | Workspace admin | Platform admin (you) |
|---|---|---|
| Who | Customer OWNER/ADMIN | You / your support staff |
| Sees | Their own workspace | All workspaces and users |
| Where | Main app, M11–M14 | Separate app `apps/admin` |

Why a separate app (same repo): customers never download admin code or routes; it can live
on its own domain behind extra protection (Cloudflare Access / IP allowlist / required MFA);
it deploys on its own; it reuses `packages/api-client` and `packages/ui`.

Backend work it needs first (none of this exists yet):
- [ ] **A.1** Platform-admin identity (separate from tenant roles), MFA required.
- [ ] **A.2** `/api/v1/admin/*` endpoints. Cross-tenant reads can't use the runtime DB role
      (it can't bypass row-level security, by design): use a separate DB role or narrow
      `SECURITY DEFINER` functions, and audit every admin action.
- [ ] **A.3** Read views: workspaces (plan, members, usage), users, signups over time.
- [ ] **A.4** Operations views from data the API already has: outbox backlog and failed
      events, BullMQ queue depths and failed jobs, failing webhook deliveries, rate-limit and
      security events.
- [ ] **A.5** Support actions: change plan, disable a user, resend verification (all audited).

### Logs and metrics in the admin console

Recommendation: **don't build a log/metrics viewer; link into Grafana.** The logs are pino
JSON on stdout (Railway now; Loki in production via the compose stack), metrics are
Prometheus, traces are Tempo, and Grafana already queries all three. A home-made viewer
means a log store, a query API, search, live tail and access control: weeks of work to get a
worse Grafana.

What the console should do instead:
- [ ] **A.6** Deep links: from a failed request, webhook delivery or user, open Grafana
      Explore pre-filled with the correlation ID / user ID / tenant ID and time range.
- [ ] **A.7** A few key numbers on the console home (from Prometheus via a small backend
      endpoint): request rate, error rate, p95 latency, queue backlog. Optional: embed Grafana
      panels (needs Grafana embedding + auth), only if links aren't enough.
