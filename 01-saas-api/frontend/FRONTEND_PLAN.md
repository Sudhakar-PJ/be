# Frontend plan (Next.js + TypeScript)

Step-by-step plan for the web frontend, and later the internal admin console. Tick boxes as
steps finish. Backend behaviour the UI must handle is in `BACKEND_INTEGRATION_NOTES.md`;
this file is the order of work. Production deploy waits until this is done (see
`DEPLOYMENT.md`).

## Decisions

- [x] Framework: **Next.js (App Router) + TypeScript** (decided 2026-12-06)
- [ ] Domain name → _______ (blocks Phase 0.1; see below)
- [ ] Frontend staging host → _______ (Vercel Hobby, Cloudflare, or Railway Hobby)
- [x] Admin: workspace admin settings live **in the main app**; the internal platform console
      is a **separate app in the same repo** (see "Admin console" below)
- [x] Logs and metrics: **Grafana** (already in docker-compose) for raw logs/metrics/traces;
      the admin console links into it rather than re-implementing a log viewer

## Why the domain comes first

The refresh cookie is `SameSite=Strict` with path `/api/v1/auth`. Browsers only send it when
the page and the API are the **same site**. `*.up.railway.app` and `*.vercel.app` are on the
public suffix list, so `my-app.vercel.app` → `be-production-….up.railway.app` is cross-site:
login works, but every refresh fails and users are logged out after 15 minutes.

Options:
1. **Buy a domain (recommended, ~$10/year):** `app.example.com` (frontend) and
   `api.example.com` (Railway custom domain). Same site, no proxy, and the same domain lets
   Resend send to anyone (and lets you turn off click tracking). Needed for production anyway.
2. **Proxy through Next.js** (`/api/*` rewrite to the API): works without a domain, but the API
   then sees the frontend server's IP for every user, so per-IP limits (login 20/min) are
   shared by everyone unless `trust proxy` and IP forwarding are reworked. Only as a stopgap.

## Stack

| Concern | Choice | Why |
|---|---|---|
| UI | Tailwind CSS + shadcn/ui | Accessible components you own, no runtime lock-in |
| Server state | TanStack Query | Caching, retries, optimistic updates, infinite lists (keyset pagination) |
| API client | `openapi-typescript` + `openapi-fetch`, generated from `/openapi.json` | Types follow the backend; a changed endpoint breaks the build, not the user |
| Forms | react-hook-form + zod | Map RFC 9457 `errors[]` onto fields |
| Tests | Vitest + Testing Library, MSW for API mocks, Playwright for end-to-end | Unit → component → real flows against local/staging API |
| Repo | pnpm workspaces in `01-saas-api/frontend` (`apps/web`, later `apps/admin`, `packages/*`) | Admin console shares the API client and UI kit |

Rendering: the access token lives in browser memory (per the integration notes), so pages
behind login are client-rendered (`"use client"` app shell + TanStack Query). Server
Components fit public pages (landing, pricing, invite preview).

---

## Phase 0: setup

- [ ] **0.1** Domain bought; DNS for `api.` pointed at Railway (custom domain on the `be`
      service); `app.` reserved for the frontend host.
- [ ] **0.2** Monorepo scaffold: pnpm workspace, `apps/web` (Next.js, TS strict, ESLint,
      Prettier), `packages/api-client`, `packages/ui`, shared tsconfig.
- [ ] **0.3** `packages/api-client`: script that generates types from the API's
      `/openapi.json`; commit the generated file; CI fails if it is stale.
- [ ] **0.4** CI job for the frontend (GitHub Actions): lint, typecheck, unit tests, `next build`.
      Path-filtered so backend-only pushes don't run it (and vice versa).
- [ ] **0.5** Env config: `NEXT_PUBLIC_API_URL` (local `http://localhost:4000`, staging `https://api.<domain>`).

## Phase 1: foundation (no screens yet, everything later depends on it)

- [ ] **1.1** API client wrapper: `credentials: "include"`, `Authorization: Bearer` from memory,
      `X-Tenant-ID` from the active workspace, problem-details errors typed by `code`,
      correlation ID captured from every response.
- [ ] **1.2** Session manager: access token in memory; proactive refresh ~2 min before expiry;
      **single-flight** refresh shared by all requests; **cross-tab** coordination
      (`navigator.locks` or `BroadcastChannel`) so only one tab rotates the refresh token
      (rotation is single-use: a duplicate refresh revokes the whole session).
- [ ] **1.3** Central error handling: forced sign-out codes → login with return URL;
      `TOKEN_EXPIRED` → refresh and retry once; 429 → honour `Retry-After`; 503 → backoff with
      jitter (GETs, and writes only with an `Idempotency-Key`); workspace-policy 403s
      (`MFA_SETUP_REQUIRED`, `MFA_REQUIRED`, `SSO_REQUIRED`) → dedicated screens.
- [ ] **1.4** App shell: layout, auth guard, toasts that show a copyable correlation ID, error
      boundary, loading skeletons.
- [ ] **1.5** Test harness: MSW handlers for auth/refresh, a test for the refresh race (two
      tabs, ten parallel 401s → exactly one refresh).

## Phase 2: authentication

- [ ] **2.1** Sign up, sign in, sign out.
- [ ] **2.2** MFA step after login (TOTP or backup code; locked/used token states).
- [ ] **2.3** `/verify-email?token=` page (calls the API, then `history.replaceState` to drop
      the token) + "verify your email" banner with resend.
- [ ] **2.4** Forgot password, `/reset-password?token=` page.
- [ ] **2.5** "Session ended, sign in again" screen.

## Phase 3: workspaces

- [ ] **3.1** Create workspace; workspace switcher; active workspace in the URL
      (`/w/[workspaceId]/…`) and in the API client.
- [ ] **3.2** Invitation flow: `/invitations/[token]` preview → sign in/up → verify → accept
      (all error codes from the integration notes, §4).
- [ ] **3.3** Role-aware UI (hide what the role can't do; still handle 403 and refetch the role).

## Phase 4: projects and tasks (the core product)

- [ ] **4.1** Projects: list, create (with `Idempotency-Key`), detail, edit, archive.
- [ ] **4.2** Task list: filters, search (debounced), custom-field filters, infinite scroll on
      keyset cursors.
- [ ] **4.3** Board view by status, drag to change status (optimistic update, roll back on error).
- [ ] **4.4** Task detail: edit with `If-Match`/version; **conflict UI** on 409/412 (show
      both versions, let the user choose); subtasks; relations; custom fields; activity.
- [ ] **4.5** Task deep links from emails: `/projects/:projectId/tasks/:taskId?workspace=`.

## Phase 5: workspace admin settings (OWNER/ADMIN, inside the main app)

- [ ] **5.1** Members and roles; transfer ownership; remove member.
- [ ] **5.2** Invitations: send, list, revoke.
- [ ] **5.3** Project members and visibility.
- [ ] **5.4** Custom field definitions.
- [ ] **5.5** Access tokens (raw token shown once) and webhooks (secret shown once, delivery
      log, rotate secret, https-only validation).
- [ ] **5.6** Trash and restore (parent-deleted conflicts), workspace export download.
- [ ] **5.7** Security policies: enforce MFA / SSO, allowed email domains.

## Phase 6: account

- [ ] **6.1** Profile.
- [ ] **6.2** Sessions/devices with revoke; security log with paging.
- [ ] **6.3** MFA setup, backup codes (shown once), re-auth modal for sensitive actions
      (`REAUTH_REQUIRED`, wrong password ≠ session expired).
- [ ] **6.4** Delete account (sole-owner check).

## Phase 7: SSO

- [ ] **7.1** Settle the open backend item first (OIDC callback returns JSON to the API URL;
      integration notes §7). Then build the SSO buttons and callback page.

## Phase 8: hardening

- [ ] **8.1** Error tracking (e.g. Sentry) with tokens stripped from URLs; no tokens to analytics.
- [ ] **8.2** Security headers (CSP, frame-ancestors), accessibility pass, Lighthouse.
- [ ] **8.3** Playwright suite for the main journeys against local API in CI.

## Phase 9: staging

- [ ] **9.1** Deploy `apps/web` to staging at `app.<domain>`.
- [ ] **9.2** Backend `be` service: `CORS_ORIGIN=https://app.<domain>`,
      `APP_BASE_URL=https://app.<domain>` (email links then open frontend pages).
- [ ] **9.3** Run the Playwright suite and the Verify journeys against staging.

Then: production (DEPLOYMENT.md, own server near India).

---

## Admin console (internal, separate app: after Phase 9)

Two different "admins":

| | Workspace admin | Platform admin (you) |
|---|---|---|
| Who | Customer OWNER/ADMIN | You / your support staff |
| Sees | Their own workspace | All workspaces and users |
| Where | Main app, Phase 5 | Separate app `apps/admin` |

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
