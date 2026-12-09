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

- **Workspace security policies are read-only.** The tenant has `enforce_2fa` and
  `sso_required`, but `PATCH /tenants/:id` only accepts `name`; no endpoint sets the
  policies or allowed email domains. M12 shows them read-only until the backend adds one.
- **Custom field definitions** can be created and deleted, not edited (no PATCH).
- **No audit-log endpoint** for workspace admins (the audit module has no routes). Only the
  user's own security events are readable (`GET /users/me/security-events`).
- **SSO callback** returns JSON to the API URL (integration notes §7): SSO waits on that.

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
building blocks, "session ended" screen, "workspace requires MFA/SSO" screens.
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

### M5. Workspaces
Create workspace, workspace switcher, `/w/$workspaceId/…` routes, active workspace sent as
`X-Tenant-ID`, `TENANT_ACCESS_DENIED` removes it from the switcher, role available to the
UI (hide what the role can't do; refetch the role after `INSUFFICIENT_PERMISSIONS`).
**Done when:** switching workspaces clears the previous workspace's cached data; a removed
member is moved to another workspace cleanly; VIEWER sees no edit actions.

### M6. Invitation acceptance
`/invitations/$token`: public preview → sign in/up → verify email → accept, with every
outcome (`EMAIL_NOT_VERIFIED`, `INVITATION_EMAIL_MISMATCH`, expired/revoked/used).
**Done when:** E2E covers new user and existing user accepting; each error state has a
clear next step.

### M7. Projects
Project list, create (with `Idempotency-Key`), detail, edit, archive/unarchive, delete
(type-to-confirm), visibility and lead (only admins or the lead: `PROJECT_LEAD_REQUIRED`),
PRIVATE projects return 404 for non-members.
**Done when:** a double-clicked create makes one project; `PROJECT_KEY_ALREADY_EXISTS` shows
inline; break-ui pass on the list.

### M8. Task list
Dense task table: filters (status, assignee incl. me/unassigned, custom fields), debounced
search, sort, keyset infinite scroll, all filters in the URL, create task.
**Done when:** filters survive reload and sharing the URL; 10k-task fixtures scroll
smoothly; break-ui pass (long titles, empty, error, 320px, 200% zoom, dark).

### M9. Task detail
Side sheet from the list, plus a full page for deep links
(`/projects/$projectId/tasks/$taskId?workspace=`, used by emails). Edit with version/If-Match
and a **conflict view** on 409/412 (show both, let the user choose); subtasks; relations
(with hierarchy errors inline); custom field values; activity; delete with undo toast.
**Done when:** a concurrent edit in another tab produces the conflict view, never a silent
overwrite; the email deep link opens the right workspace and task.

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
