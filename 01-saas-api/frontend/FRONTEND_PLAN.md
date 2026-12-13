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
- [ ] Error tracking (Sentry or none) → decide in M16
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

## Backend gaps found while planning

- **Task list has no sort** (found in M8). `GET /tasks` always orders by `created_at DESC`
  (the keyset cursor is built on it), so the list can't sort by priority, due date or
  status. Sorting the loaded pages in the browser would be wrong once there's a second
  page, so M8 ships newest-first only. Needs a `sort` parameter with a cursor per sort key.
- **Task filters take one value each** (found in M8). `status`, `priority` and `issueType`
  accept a single value, so "all open tasks" (everything but Done and Canceled) isn't one
  query. The filter controls are single-choice to match.
- **No total count on task lists** (found in M8). `pageInfo` has no total, so the list says
  "300 tasks so far" while pages are still to come, not "300 of 2,140".
- **Archived projects still accept tasks** (found in M8). `POST /tasks` doesn't check the
  project's status. The UI offers no New task in an archived project; the API would still
  take one.
- **FREE plan rate limit is tight for the app** (found in M9). `PLAN_RATE_LIMITS.FREE` is 60
  requests a minute per user. Opening one task fetches the task, subtasks, links, activity and
  each linked task (5–8 requests), so triaging a dozen tasks a minute, or a few reloads, hits
  429. The sections then say "too many requests" with a retry, but it shows up in normal
  use. Consider a higher FREE budget for reads, or the next item.
- **Relations carry only task IDs** (found in M9). `GET /tasks/{id}/relations` returns IDs, so
  the UI fetches each linked task to show its number and title (one request per link).
  Embedding `{number, title, projectId, status}` of the other task would make it one request.
- **Project list can't filter by status** (found in M7). `GET /projects` has only `cursor`
  and `limit`, so archived projects are listed with active ones (marked and muted).
- **Workspace summary counts private projects** (found in M7). `GET /tenants/{id}` counts
  `projects` outside the user's RLS context, so the overview's project count includes
  private projects the viewer can't open, and reveals that they exist.
- **Member lists are database rows** (found in M7): `GET /tenants/{id}/members` and
  `GET /projects/{id}/members` send snake_case; batch 1 of the response schemas should map them.

- **Duplicate workspace slug** (found in M5) returns the generic `409 RESOURCE_CONFLICT`
  (Postgres 23505), not a specific code. The create form maps it to the short-name field,
  which is right today only because the slug is the one unique column on that insert.
- **No Idempotency-Key on `POST /tenants`** (found in M5). A retried create after a lost
  response makes a second workspace; the form only prevents double submits.

- **Workspace security policies are read-only.** The tenant has `enforce_2fa` and
  `sso_required`, but `PATCH /tenants/:id` only accepts `name`; no endpoint sets the
  policies or allowed email domains. M12 shows them read-only until the backend adds one.
- **Custom field definitions** can be created and deleted, not edited (no PATCH).
- **No audit-log endpoint** for workspace admins (the audit module has no routes). Only the
  user's own security events are readable (`GET /users/me/security-events`).
- **SSO callback** returns JSON to the API URL (integration notes §7): SSO waits on that.
- **Readiness body is undocumented** (found in M0). `GET /ready` and `/health/ready` return
  the `checkReadiness()` result (overall status plus PostgreSQL and Redis checks) with 200 or
  503, but `src/docs/openapi.ts` declares no response schema, so the generated client types
  the body as unknown. The status widget shows only ready/not ready until a schema is added.
  The 503 body is that same object, not RFC 9457 problem details.
- **No success response body is documented** (found in M2). In `src/docs/openapi.ts` the
  `op()` helper emits `success` as a description only, so all 69 2xx responses in
  `/openapi.json` have no content schema and the generated client types every response
  body as undefined. Requests, parameters and errors are typed; responses are not. M2 only
  needs the token (`data.accessToken`), read with a runtime check. **Decide before M4:**
  add response schemas to the backend spec (preferred: types stay generated), or validate
  each response in the frontend with zod schemas written by hand.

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

**Status (2026-12-13): built, awaiting review.** A title in the list opens the task in a side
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

### M11. Workspace admin: people
Members and roles, remove member, transfer ownership, invitations (send, list, revoke),
project members.
**Done when:** OWNER/ADMIN only; the sole-owner and self-demotion cases show clear messages.

### M12. Workspace admin: configuration
Workspace name; custom field definitions (create, delete; no edit, backend gap); security
policies shown **read-only** (backend gap).
**Done when:** custom fields created here appear in task forms and filters.

### M13. Workspace admin: integrations
Access tokens (scopes; raw token shown once), webhooks (https-only URL check, secret shown
once, delivery log, rotate secret, edit, delete, "URL must be public" for failing deliveries).
**Done when:** shown-once secrets never land in the query cache or logs and are cleared when
the dialog closes; the user must confirm they saved them.

### M14. Workspace admin: data
Trash with restore (parent-deleted and key-conflict cases), workspace export download
(gzip NDJSON streamed to a file; a cut-off file reported as failed).
**Done when:** restoring a task whose project is deleted links to the project; a large
export downloads without loading it into memory.

### M15. Account
Profile; change password; sessions/devices with revoke (one, all others); security log
with paging; MFA setup, disable and backup codes, behind the re-auth dialog; delete account
(blocked while sole owner of a workspace).
**Done when:** re-auth wrong password shows in the dialog and never signs out; changing the
password signs out other sessions; backup codes are shown once with "I saved them".

### M16. Hardening
Production CSP and security headers (host config), accessibility pass
(web-design-guidelines), `motion-audit` review, bundle size and route splitting check,
Lighthouse, full E2E journey suite in CI against the local API, error tracking decision.
**Done when:** no critical a11y or security findings; E2E green in CI; production build
served with the headers.

### Later (not scheduled)
- **SSO** sign-in buttons and callback page, after the backend callback item is settled.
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
