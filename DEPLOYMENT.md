# Deployment Plan: Staging, then Production

> **Status:** not started. The app has never been deployed; it is still in development.
> Written 2026-12-06. Update the checklists below as steps get done.

---

## For Claude: how to use this file

When the user points you at this file, act as a hands-on deployment guide. The user knows
the code well but has **never deployed anything**. Explain each concept the first time it
comes up, in plain words.

1. **Re-check the facts first.** Read the "Current state" section, then verify it against the
   repo: `01-saas-api/docker-compose.yml`, `01-saas-api/backend/Dockerfile`,
   `01-saas-api/backend/src/config/env.ts`, `.github/workflows/`. Things may have changed.
   Also re-check provider prices and free-tier limits on the web; they change often.
2. **Check the prerequisites (Phase 0).** If any are open, say which and offer to do them
   first. Don't deploy with mock email.
3. **Confirm the decisions** in the "Decisions to make" section with the user, giving a
   recommendation for each. Record their answers in this file.
4. **Guide one step at a time.** For each step, say what it does and why, give the exact
   commands (filled in for their setup), then **wait for the user to run them and report
   back** before moving on. Commands on their VPS or accounts are run by the user, not by you.
   Have them paste output, and check it.
5. **Write the files the steps need** (production compose file, Caddyfile, backup script,
   deploy workflow, `.env.staging.example`) in the repo, and commit them to `main` when the
   user asks. The user commits directly to `main`; don't create branches.
6. **Never ask for, print, or store secret values** (keys, passwords, tokens). Give the
   commands that generate them and have the user put them in the server's `.env` themselves.
   Real `.env` files must never be committed.
7. **Tick the checkboxes in this file** as steps get done, so the next session can resume.

---

## Current state (as of 2026-12-06)

- **Code:** Node 22 + Express + TypeScript API in `01-saas-api/backend`. Frontend in
  `01-saas-api/frontend` (not deployed yet).
- **Docker:** `01-saas-api/backend/Dockerfile` already builds a production image: multi-stage,
  `node:22-alpine`, runs as a non-root user, uses `dumb-init`, and includes `migrations/` and
  `scripts/migrate-down.cjs`.
- **Compose:** `01-saas-api/docker-compose.yml` has the services `migrate` (runs
  `npm run migrate:up`), `app` (API, port 4000), `worker` (`node dist/jobs/worker.js`), `redis`
  and `postgres-test`, plus a local monitoring stack (`prometheus`, `alertmanager`, `tempo`,
  `loki`, `promtail`, `grafana`). It is a **development** file; production needs its own.
- **Staging (live since 2026-12-06):** https://be-production-3e0439ec.up.railway.app on Railway (API + worker + Redis, Free plan, US East); Postgres on Neon `main`. Local dev uses the Neon `dev` branch; integration tests use local Docker Postgres. Pushes to `main` auto-deploy staging after CI.
- **Production:** not yet. Decided 2026-12-06: production and the move to a real server (near India, self-hosted Postgres/Redis) come **after the frontend is completed**.
- **CI:** GitHub Actions runs lint, format check, typecheck and tests against Postgres 18.
  Railway deploys staging after CI passes (no deploy job needed in Actions).
- **Verify:** CodeRabbit Verify is set up, with eleven saved journeys. They can be run against
  staging later.
- **Health checks:** `GET /api/v1/ready` (checks the database and Redis) and `/api/v1/health`.
- **Monitoring on staging:** Railway's built-in graphs and logs plus UptimeRobot only. No
  Prometheus/Grafana there (Railway Free has no free service slot; the metrics ports are
  private to the Railway project). See "Monitoring & logs" for the decision.
- **Next (from 2026-12-06):** backend paused; work moves to the customer frontend
  (`01-saas-api/frontend/FRONTEND_PLAN.md`). Admin console backend work is listed under
  "Admin backend" below.

---

## Phase 0: prerequisites (finish before deploying)

- [x] **Real email sending** *(code done 2026-12-06)*. Resend provider plus HTML and text
      templates for all five emails (welcome, verify, password reset, workspace invitation,
      task assigned). Invitations are now emailed too. Selected by `EMAIL_PROVIDER`; the app
      **refuses to start in production with `mock`**.
      - Still to do (the user does this, in the Resend dashboard): create an account and
        an API key, and put it in the server's `.env` as `RESEND_API_KEY`.
      - **No domain yet:** the sender `onboarding@resend.dev` only delivers to the
        Resend account owner's own address. Fine for staging tests; real users need a
        domain verified in Resend (add the SPF/DKIM DNS records it shows), then set
        `EMAIL_FROM="App <no-reply@yourdomain>"`.
      - Note: the dev `docker-compose.yml` runs `app`/`worker` with `NODE_ENV=production`,
        so it needs `ENCRYPTION_MASTER_KEY` and a non-mock email provider to start.
- [x] **Alert routing** *(code done 2026-12-06)*. Alerts are emailed over SMTP: Resend
      (separate API key, shares the 100/day quota) or Gmail (independent of Resend).
      Settings live in `backend/.env.alerts` (gitignored, its own file so Alertmanager
      never sees the app's secrets); see `backend/.env.alerts.example` and
      `backend/docker/alertmanager/start.sh`. Without that file Alertmanager still starts,
      but alerts go nowhere, and it logs a warning.
      - Still to do (the user does this, on the server): copy `.env.alerts.example` to
        `.env.alerts` and fill in one option. Resend: a second API key; without a domain
        `ALERT_EMAIL_TO` must be the Resend account's own email. Gmail: turn on 2-Step
        Verification and create an **app password**.
      - Test after deploy: stop the worker for ~2 minutes; a `WorkerDown` email should
        arrive, then a `[RESOLVED]` one after restarting it.
- [ ] **Backups.** Confirm the chosen Neon plan's point-in-time restore window. If you
      self-host Postgres, build and test backups (see step 6).
- [x] *(Optional)* Error tracking → **none for now** (decided 2026-12-21, M16 part 6).
      Decide again at the production move (step P7).
- [x] **Independent code review of the unreviewed work.** *(done 2026-12-06: 9 findings,
      all fixed; adds migration 030.)* Run `/code-review` on
      **`3fa0df3..HEAD`**. That range covers:
  - `101b3c5` and `1a0b65c`: audit-log coverage for workspace admin actions, and the account
    security log (`security_events`, migrations 028–029)
  - `08f8144`: the webhook fix for hostname URLs
  - the full OpenAPI documentation for every route

  None of this has had an independent review yet. Verify found a real bug (webhooks to
  hostname URLs) that the tests missed, so a second review is worth doing. Fix what it finds,
  then rerun the unit and integration tests.
- [x] **More Verify journeys** *(done 2026-12-06)*. Added five journeys for areas with no
      end-to-end coverage, so there are 11 now:
  - [x] GDPR: account anonymisation, and a separate journey for workspace export
  - [x] MFA: TOTP setup, enable, login with TOTP, backup codes, disable
  - [x] Session management: list sessions, revoke one, revoke all others, refresh-token reuse
  - [x] Custom fields: define, use on tasks, filter, delete

  Full run against `main` at `b1b6628`: **all 10 journeys passed**, and the export journey
  (added after it, run on its own) passed too. The new journeys don't contain database credentials;
  the six older ones still contain the local test connection string.

---

## What has to run, wherever you deploy

| Piece | Command / what | Notes |
|---|---|---|
| API | `node dist/index.js`, port 4000 | The only part reachable from the internet (behind HTTPS) |
| Worker | `node dist/jobs/worker.js` | Webhooks, emails, outbox relay, clean-up jobs. **Must run 24/7.** |
| Migrations | `npm run migrate:up` | Runs once **before** each new version starts. Needs `MIGRATION_DATABASE_URL` (schema owner). |
| Postgres 18 | the database | The only part where data loss is a disaster |
| Redis | rate limits, BullMQ queues, caches | Losing it is mostly an annoyance; use AOF persistence so queued jobs survive |
| Frontend | static build | Vercel, Netlify or Cloudflare Pages (free) |
| Metrics | ports 9100 (API) and 9101 (worker) | **Never expose these publicly** |

**Environment variables for each environment** (from `backend/src/config/env.ts`):

- **Always set these with new values for each environment:**
  - `NODE_ENV=production`
  - `DATABASE_URL`: the `app_runtime` role, `sslmode=verify-full`
  - `DATABASE_SSL_MODE`: `auto` (verified TLS in production) unless the database uses a
    self-signed certificate (`no-verify`) or has no TLS on a private network (`disable`)
  - `MIGRATION_DATABASE_URL`: the schema owner
  - `REDIS_URL`
  - `JWT_ACCESS_PRIVATE_KEY` and `JWT_ACCESS_PUBLIC_KEY`: a new RS256 pair for each environment
  - `JWT_KEY_ID`
  - `ENCRYPTION_MASTER_KEY`: `openssl rand -hex 32`. The app **refuses to start** in
    production if this is all zeros.
  - `CORS_ORIGIN`: the real frontend URL
  - `ALLOW_PRIVATE_WEBHOOK_URLS=false`
  - `OIDC_REDIRECT_BASE_URL`: the public API URL, if SSO is used
  - `EMAIL_PROVIDER=resend` and `RESEND_API_KEY`: a separate key per environment
  - `EMAIL_FROM` (and optionally `EMAIL_REPLY_TO`): `onboarding@resend.dev` until a domain is verified
  - `APP_NAME` and `APP_BASE_URL`: the real frontend URL, used for links in emails
- **Review:**
  - `LOG_LEVEL`
  - `DATABASE_POOL_MAX`
  - `READINESS_REQUIRE_DEPENDENCIES`
  - `OTEL_TRACING_ENABLED` and `OTEL_EXPORTER_OTLP_ENDPOINT`: turn tracing off unless a
    collector exists
  - `METRICS_PORT` and `WORKER_METRICS_PORT`
- **Rotate after the first migration** the `app_runtime` password, which migration 007 sets
  to a placeholder: `ALTER ROLE app_runtime WITH PASSWORD '<strong>';`
- **Staging and production must never share secrets.**

---

## Hosting options (summary of the 2026-12-06 discussion)

### Option A: Render
- Connect GitHub; Render builds the `Dockerfile` and gives you HTTPS. Very little to learn.
- **Free tier doesn't fit this app:**
  - Free web services shut down after about 15 minutes idle, with a 30–60 second cold start.
  - **Background workers aren't free** (about $7/month), and this app needs one.
  - Free Postgres is deleted after about 30 days, and free Redis is tiny with no persistence.
- Fine for a throwaway demo. A **paid** Render setup (about $20–30/month for API, worker,
  database and Redis) works well and is low effort.

### Option B: rent a VPS
- Hetzner (about €4–5/month), DigitalOcean or Vultr (about $6/month). A $5–10 server easily
  handles 10k users.
- You run Docker Compose on it, with **Caddy** in front for automatic HTTPS, and point DNS at
  its IP address.
- **You are the operations team:** OS updates, a firewall, backups (and testing restores),
  disk space, restarts.

### Option C: Railway (chosen for staging, 2026-12-06)
- Connect GitHub; Railway builds the `Dockerfile`, runs each piece as a "service" (API,
  worker, Postgres, Redis), and gives a free `*.up.railway.app` address **with HTTPS**, so no
  domain is needed. Services talk over a private network (`<service>.railway.internal`), and
  only services you give a public domain are reachable from the internet, so ports 9100/9101
  stay private by default.
- **Plans (checked 2026-12-06 on railway.com/pricing and docs.railway.com/pricing/plans;
  re-check before relying on them):**
  - **Trial:** $5 of credit for 30 days, no card. Up to 5 services. When it runs out,
    services stop.
  - **Free:** $5 usage/month, **max 3 services, 0.5 GB RAM each, and services sleep after
    5–10 minutes** without outbound traffic. **Chosen for staging (2026-12-06)**, with
    Postgres moved to Neon's free tier so only 3 services run on Railway: API, worker, Redis.
  - **Hobby: $5/month, includes $5 of usage**, always-on, 50 services, volumes up to 5 GB.
    The upgrade path if Free runs out of credit or sleeping gets in the way.
  - Usage rates: RAM $10/GB/month, CPU $20/vCPU/month, volumes $0.15/GB/month, egress
    $0.05/GB. Builds are free.
- **Rough cost for staging:** API, worker and Redis together use roughly 0.4–0.6 GB of RAM
  and very little CPU when idle. At $10/GB/month that is about **$4–6/month**, right at the
  Free plan's $5 credit: watch usage in the dashboard in the first week. *Measured 2026-12-06: ~90 MB API + ~80 MB worker + 7 MB Redis steady, so about $2/month.* When the credit is
  used up, services stop until next month (or upgrade to Hobby). The worker and Redis talk to
  each other constantly, so they likely never sleep; the API sleeps when idle and its first
  request after that is slow.
- **Postgres on Neon (free tier):** `DATABASE_SSL_MODE=auto` already uses verified TLS for
  Neon. Neon's free compute also suspends when idle, so the first query after a quiet spell
  takes a moment. It is also the likely production database, so staging tests the real setup.
- **Database backups:** the pricing pages don't say. Check the Postgres service's settings
  for a backups option during setup; for staging it matters less.

### Managed (Neon, Upstash) vs self-hosted (Docker on the VPS)

| | Managed | Self-hosted in Docker |
|---|---|---|
| Backups | Automatic, point-in-time restore | You build them; forget and the data is gone |
| Cost | Free tiers, then pay as you grow | Included in the server price |
| Effort | Close to none | Updates, backups, monitoring |
| Risk | Provider outages and limits | Disk dies means data dies, unless you have backups |

**BullMQ and Upstash:** BullMQ polls Redis constantly, even when idle, and Upstash bills per
command, so a 24/7 worker can use up the free tier fast. Redis in Docker next to the app has
no such cost.

### Recommendation
- **Staging:** one cheap VPS running everything in Docker, Postgres and Redis included.
  Cheap, and you learn safely.
- **Production:** a VPS for the API, worker and Redis, with **Postgres on Neon** (managed
  backups and point-in-time restore). Roughly $5–25/month.
- **Frontend:** Vercel, Netlify or Cloudflare Pages (free).
- **Deploys:** GitHub Actions builds the image and deploys on every push to `main`.

---

## Monitoring & logs after deployment

**What the app produces:**

| | What | Where it goes |
|---|---|---|
| Logs | One JSON line per request, error and job (pino). Pretty output in development, plain JSON in production. | stdout, captured by Docker |
| Metrics | Request rate and latency, errors, database pool, queue sizes (prom-client) | `/metrics` on ports **9100** (API) and **9101** (worker). Something must collect them. |
| Traces | OpenTelemetry, one request across components | Off unless a collector exists (`OTEL_TRACING_ENABLED`) |

Locally, `docker-compose.yml` runs the full viewing stack: Prometheus with Alertmanager,
Loki with Promtail, Tempo and Grafana.

**Options on a server:**
1. **Bare minimum (free, no setup):**
   - `docker compose logs -f app worker` over SSH, or `docker compose logs app | grep ERROR`
   - a free uptime checker (for example UptimeRobot) that calls `/api/v1/ready` every minute
     and emails on failure

   It works, but you only look after something breaks, and there are no graphs.
2. **Run the same Grafana stack on the server.** It needs roughly 1–2 GB of RAM, which is too
   much for a $5 server alongside the app; you'd need a bigger server or a second one.
3. **Grafana Cloud free tier (recommended).** Install one small agent, **Grafana Alloy**, on
   the server. It reads `localhost:9100` and `:9101` and the Docker logs, and ships them to
   hosted Grafana for dashboards, log search and alerts. Check the free-tier limits when
   setting it up.

**Alert emails need Prometheus + Alertmanager running.** Prometheus evaluates the alert
rules (`backend/docker/prometheus/rules/slo-alerts.yml`: ApiDown, WorkerDown, error/latency
burn rates, DB pool, failing jobs/outbox/audit) and Alertmanager emails them using
`backend/.env.alerts`. Option 1 alone runs neither, so no alert emails arrive. Prometheus and
Alertmanager by themselves are light (roughly 150–250 MB RAM together, unlike the full
Grafana stack), so run just those two next to the app even on a small server. With option 3,
alerts move to Grafana Cloud's own alerting (set up an email contact point there instead).

**Plan (updated 2026-12-06):**
- **Staging (Railway):** no monitoring services. Railway's graphs/logs and UptimeRobot are
  enough with no real users. Monitoring services elsewhere (e.g. Render) don't help: they
  can't reach the private metrics ports, and Render's free tier sleeps when idle and has no
  persistent disk. If dashboards are wanted before production, use Grafana Cloud's free
  tier scraping public `/metrics` URLs, but only after adding auth to them (AB10).
- **Production (own server):** option 3 (Grafana Alloy → Grafana Cloud) or option 2 (the
  compose stack on the box), plus Prometheus and Alertmanager for alert emails. Both reach
  9100/9101 over localhost, so the metrics ports stay private.
- The admin console shows current numbers and ops data without any of this (AB6, AB8) and
  links to Grafana for history once it exists (AB9).

Whichever you pick, **ports 9100 and 9101 (and Prometheus 9090 /
Alertmanager 9093) must never be reachable from the internet.**

> **Docker gotcha:** ports published as `"9090:9090"` in Compose listen on every interface
> and **bypass ufw**. On a server, publish internal ports as `"127.0.0.1:9090:9090"` (or
> don't publish them at all) and check from another machine that they're closed.

**Also set up:**
- Docker log rotation (`json-file` driver with `max-size` and `max-file`) so logs can't fill
  the disk
- Prometheus + Alertmanager with `backend/.env.alerts` filled in (Phase 0), and a test
  alert (stop the worker for ~2 minutes, expect a `WorkerDown` email)

---

## API docs in deployed environments

The OpenAPI spec is served at `/openapi.json` and the Swagger UI at `/docs`. It is built from
the same Zod schemas used for validation, and a unit test (`tests/unit/openapi-coverage.test.ts`)
fails if a route is undocumented. **Both are public by default, in every environment.**

- Keep them public if outside developers should use the API (PATs and webhooks).
- Otherwise, turn them off in production or put them behind authentication; it's a small
  change in `src/app.ts`.
- Also add the staging and production URLs to `servers` in `src/docs/openapi.ts`, so "Try it
  out" works against them. Today it only lists `http://localhost:4000`.

---

## Decisions to make (record the answers here)

- [x] Staging host: VPS (recommended) / paid Render / other → **Railway** (decided 2026-12-06; no server or domain to buy). See "Step-by-step: staging on Railway".
- [ ] VPS provider and region (close to users) → _______
- [x] Staging Postgres: Docker on the VPS (recommended) / Neon branch → **Neon free tier** (decided 2026-12-06; Railway Free allows only 3 services). Staging uses the existing Neon project's `main` branch; local dev moves to a separate `dev` branch, because a shared database would share the outbox (local and staging relays stealing each other's events) and mix encryption keys.
- [x] Staging region → **Railway US East**, next to Neon (AWS us-east-2). The API must sit close to the database; users in India pay one long round trip per request instead of one per query. Production for Indian users: everything in Mumbai/Singapore.
- [ ] Production Postgres: Neon (recommended) / self-hosted → _deferred (asked 2026-12-06); backups depend on this_
- [x] Redis (staging): Docker on the VPS (recommended) / Upstash → **Railway Redis service** on the Free plan (decided 2026-12-06)
- [ ] Domain name, and who manages its DNS → _none yet; staging on the server IP for now (2026-12-06). Needed later for HTTPS and for Resend to email anyone but the account owner._
- [x] Email provider (from Phase 0) → **Resend** (free tier: 3,000/month, 100/day); domain to verify once bought. **When adding the domain, turn OFF click and open tracking on it** (seen 2026-12-06: links are rewritten through `resend-clicks.com`, so one-time verification/reset tokens pass through and are logged by the tracker). Not configurable while sending from `onboarding@resend.dev`.
- [ ] Frontend host → _frontend not ready yet; backend first (2026-12-06)_
- [ ] Off-site backup storage (Backblaze B2 / Cloudflare R2 / Hetzner Storage Box) → _______
- [ ] Monitoring: bare minimum / Grafana Cloud with Alloy (recommended before real users) → _______
- [ ] Public API docs (`/docs`, `/openapi.json`) in production: public / disabled / behind auth → _______
- [ ] Frontend error tracking: Sentry (hosted) / self-hosted GlitchTip (Sentry-compatible, on the production box next to Grafana) / none → _none until the production move (decided 2026-12-21); decide at step P7_

---

## Step-by-step: staging on Railway

Commands on your machine and clicks in the Railway dashboard are done by you; Claude guides
one step at a time. Secrets are generated on your machine and pasted straight into Railway's
Variables tab, never into the chat or a committed file.

- [x] **R1. Account and plan.** Sign up at railway.com with GitHub. Staging runs on the
      **Free** plan (3 services: API, worker, Redis). Upgrade to Hobby only if the $5 credit
      runs out or sleeping becomes a problem.
- [x] **R2. Databases.** Postgres on **Neon**: in the Neon console create a separate
      `staging` project (or a `staging` branch of the existing one, Postgres 18), and copy
      two connection strings for the owner role: the **direct** one (host without
      `-pooler`) for migrations and the **pooled** one (`-pooler` host) to build the runtime
      URL in R5. Redis on **Railway**: new project → add **Redis**.
- [x] **R3. API service.** Add a service from the GitHub repo, root directory
      `01-saas-api/backend` (it has the `Dockerfile`). Settings:
  - **Pre-deploy command:** `npm run migrate:up` (migrations run before each new version)
  - **Healthcheck path:** `/api/v1/ready`
  - **Networking:** generate a public `*.up.railway.app` domain, target port **4000**
- [x] **R4. Variables (API service).** Generate secrets locally:
  - `openssl rand -hex 32` → `ENCRYPTION_MASTER_KEY`
  - `openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out jwt.key && openssl rsa -in jwt.key -pubout -out jwt.pub`
    → paste the files as `JWT_ACCESS_PRIVATE_KEY` / `JWT_ACCESS_PUBLIC_KEY` (multi-line is
    fine, or one line with `\n`), then delete the files.
  - `NODE_ENV=production`, `PORT=4000`, `JWT_KEY_ID=staging-1`
  - `MIGRATION_DATABASE_URL` = Neon's **direct** owner connection string (migrations take
    advisory locks, which the pooler's transaction mode doesn't keep)
  - `REDIS_URL=${{Redis.REDIS_URL}}`. If Redis can't connect over the private network,
    append `?family=0` (lets ioredis use IPv6, which older Railway private networks need).
  - `DATABASE_SSL_MODE=auto` (Neon is detected and gets verified TLS)
  - `EMAIL_PROVIDER=resend`, `RESEND_API_KEY` (a **staging-only** key), `EMAIL_FROM`
    (`onboarding@resend.dev`), `APP_NAME`, `APP_BASE_URL` (frontend URL, or the API URL until
    there is a frontend)
  - `CORS_ORIGIN`, `ALLOW_PRIVATE_WEBHOOK_URLS=false`, `OTEL_TRACING_ENABLED=false`
  - Leave `DATABASE_URL` for R5.
- [x] **R5. First deploy, then the runtime role.** *(done 2026-12-06: live at https://be-production-3e0439ec.up.railway.app, /ready green; DB on Neon `main`, `app_runtime` password was already rotated)* The first deploy runs the migrations
      (the app itself fails to start without `DATABASE_URL`, which is expected). Then, in
      Neon's SQL editor on the staging database, rotate the placeholder password from
      migration 007: `ALTER ROLE app_runtime WITH PASSWORD '<strong>';` (generate it with
      `openssl rand -hex 24`; paste it only into Neon and Railway). Set `DATABASE_URL` to
      Neon's **pooled** connection string with the user and password swapped for
      `app_runtime` and that password, and redeploy. Check `https://<api domain>/api/v1/ready`.
- [x] **R6. Worker service.** Add a second service from the same repo and root directory,
      **start command** `node dist/jobs/worker.js`, **no public domain**, no pre-deploy
      command. Give it the same variables (Railway can share variables across services).
- [x] **R7. Smoke test.** *(done 2026-12-06: signup, Resend delivery via the worker, email verification, workspace/project/task, security log all OK; API records the real client IP, so `trust proxy` = 1 is right behind Railway. Found a bug: signup sent only the welcome email, never the verification email the welcome text promises. Fixed and deployed the same day through the CD pipeline (push → CI → Railway auto-deploy); verified on staging.)* Sign up with **your Resend account's email** (without a domain,
      Resend only delivers there), verify the email from the real message, create a
      workspace and project, invite someone, check the worker logs in Railway.
- [x] **R8. Monitoring.** Start with Railway's own logs and metrics plus a free uptime check
      on `/api/v1/ready` (for example UptimeRobot). Note that an uptime check every few
      minutes keeps the API awake and so uses more of the Free credit; every 10–15 minutes is
      a fair compromise. The Free plan has no room for more services, so the alert emails
      from Phase 0 wait for Hobby. Then add Prometheus and Alertmanager as two more services with the `ALERT_*`
      variables from `.env.alerts.example` set in Railway; this needs a small Railway-specific
      Prometheus config (scrape `api.railway.internal:9100` and `worker.railway.internal:9101`),
      to be written at this step.
- [x] **R9. Deploys.** Railway redeploys on every push to `main` by default. Turn on "wait
      for CI" in the service settings so a failing build never deploys.
- [ ] **R10. Verify against staging.** Run the CodeRabbit Verify journeys (or a manual pass)
      against the staging URL.
- [x] **R11. Load test staging.** *(done 2026-12-06: seeded 7 workspaces/38 users/320 tasks; smoke and `load` at VUS_SCALE=0.2 (15 users, 11 min, ~6,700 requests) both PASS: 0 5xx, 0 load-shed, edge cases 100% incl. at peak, OCC/idempotency working under concurrency. Peak memory: API 160 MB, worker 98 MB, Redis 7 MB; API CPU ~0.15 vCPU. Login p99 3.2 s (Argon2 on a small CPU share): watch it as users grow.)* See `01-saas-api/backend/tests/load/README.md`. Seed the
      staging database (`npm run loadtest:seed -- --yes` with the staging
      `MIGRATION_DATABASE_URL` and `DATABASE_URL` in your shell), then
      `BASE_URL=https://<api domain> PROFILE=smoke npm run loadtest`, then `PROFILE=load` with
      `VUS_SCALE=0.2` and raise it while watching memory in Railway. Email flows stay off
      (Resend free = 100/day). Check the edge-case "client IP" warning: if it fires,
      `trust proxy` doesn't match Railway's proxy hops. Clean up with
      `npm run loadtest:cleanup -- --yes`.

## Step-by-step: staging on a VPS (alternative, not chosen)


- [ ] **1. Rent and secure the server.** Create the VPS (Ubuntu LTS) and log in with an SSH
      key. Create a non-root sudo user, turn off password and root SSH login, enable
      `ufw` (allow only ports 22, 80 and 443), and turn on automatic security updates.
- [ ] **2. Install Docker** (Docker Engine plus the Compose plugin).
- [ ] **3. Production compose file.** Write `01-saas-api/docker-compose.prod.yml`:
  - services: `migrate`, `app`, `worker`, `redis` (AOF on), `postgres` (staging only,
    named volume), and `caddy`
  - no monitoring stack at first
  - no public ports except Caddy's 80 and 443
  - `restart: unless-stopped`
  - healthchecks
- [ ] **4. Environment file.** Create `.env.staging.example` (committed, no secrets). On the
      server, create the real `.env` with newly generated secrets, `chmod 600`.
- [ ] **5. Domain and HTTPS.** Add a DNS A record (for example `staging-api.<domain>`) pointing
      at the server. Write a Caddyfile that reverse-proxies to `app:4000`.
- [ ] **6. Backups.** Nightly `pg_dump`, compressed and uploaded off-site, keeping at least 7
      days. **Restore it once into a scratch database to prove it works.**
- [ ] **7. First start.** Get the code onto the server (or pull a built image), start
      `postgres` and `redis`, run `migrate`, rotate the `app_runtime` password, start `app`,
      `worker` and `caddy`. Check `https://staging-api.<domain>/api/v1/ready`.
- [ ] **8. Smoke test.** Sign up, verify the email (real email now), create a workspace and a
      project, check that a webhook gets delivered, check the worker logs.
- [ ] **9. Frontend.** Deploy it to the chosen host, pointed at the staging API URL, and set
      `CORS_ORIGIN` to match.
- [ ] **10. Deploy automation.** Add a GitHub Actions job that, after CI passes on `main`,
      builds the image, pushes it to GitHub Container Registry (GHCR), then over SSH runs
      `migrate` and restarts `app` and `worker`.
- [ ] **11. Monitoring.** See "Monitoring & logs" above:
  - an uptime check on `/api/v1/ready` (for example UptimeRobot, free)
  - Docker log rotation
  - Prometheus + Alertmanager running, `backend/.env.alerts` filled in, test alert received
  - when ready, Grafana Alloy shipping metrics and logs to Grafana Cloud
  - confirm with the firewall that ports 9100, 9101, 9090 and 9093 are closed to the outside
- [ ] **12. Verify against staging.** Run the CodeRabbit Verify journeys (or a manual pass)
      against staging.

## Admin backend (for the platform admin console)

Backend work needed before the internal admin console (`apps/admin`) can be built. The
console itself, and why it is a separate app, is in
`01-saas-api/frontend/FRONTEND_PLAN.md` ("Admin console", items A.1–A.7). Order: after the
customer frontend reaches staging (its Phase 9), before production if possible.

- [ ] **AB1. Platform-admin identity.** Separate from workspace roles (OWNER/ADMIN/MEMBER/
      VIEWER), for example a `platform_admins` table or a flag on `users` that only a
      migration or CLI can set. MFA required; short sessions; never grantable through the
      public API.
- [ ] **AB2. Cross-tenant data access.** The runtime role `app_runtime` is NOBYPASSRLS by
      design, so it can't read across workspaces. Use narrow `SECURITY DEFINER` functions
      (or a separate read-only role) that return only what the console needs. Never relax
      RLS on the normal path.
- [ ] **AB3. `/api/v1/admin/*` routes.** Own router and middleware (platform-admin check,
      strict rate limit), documented in OpenAPI under an `admin` tag. Optionally reachable
      only from the admin origin.
- [ ] **AB4. Audit every admin action** (who, what, which tenant/user, correlation ID) into
      the audit log; reads of customer data included.
- [ ] **AB5. Read endpoints:** workspaces (plan, members, usage), users, signups over time.
- [ ] **AB6. Operations endpoints:** outbox backlog and failed events, BullMQ queue counts
      and failed jobs, failing webhook deliveries, rate-limit hits and security events.
      These come from Postgres and Redis directly, no Prometheus needed.
- [ ] **AB7. Support actions:** change plan, disable/enable a user, resend verification,
      revoke a user's sessions (all audited, reauth required).
- [ ] **AB8. Live metrics snapshot:** `GET /api/v1/admin/metrics/summary` reads the API's
      own prom-client registry and the worker's `/metrics` over the private network
      (`<worker>.railway.internal:9101` on Railway, `worker:9101` in Compose) and returns a
      few current numbers as JSON. Current values only; history and graphs need
      Prometheus/Grafana (see "Monitoring & logs").
- [ ] **AB9. Grafana deep links** (once Grafana exists): config `GRAFANA_BASE_URL`; the
      console builds Explore links filtered by correlation ID / tenant / user and time.
- [ ] **AB10. Only if metrics are scraped from outside** (e.g. Grafana Cloud scraping a
      public URL instead of an agent): add bearer-token auth to the 9100/9101 metrics
      servers first. Today they have none, which is fine only while they stay private.

## Step-by-step: production (after staging has been stable for a while)

- [ ] **P1.** Create the Neon production project (Postgres 18); note its point-in-time
      restore window.
- [ ] **P2.** Repeat steps 1–5 for production with a **new** server, `.env` and secrets,
      `DATABASE_URL` and `MIGRATION_DATABASE_URL` pointing at Neon with `sslmode=verify-full`,
      and no `postgres` service.
- [ ] **P3.** Run migrations against Neon, then rotate the `app_runtime` password.
- [ ] **P4.** Start the services, check the ready endpoint, smoke test, deploy the frontend
      to the production domain.
- [ ] **P5.** Add production to the deploy workflow, ideally with a manual approval step.
- [ ] **P6.** Write a short runbook covering how to roll back (redeploy the previous image
      tag, `npm run migrate:down`), how to restore the database, and how to rotate secrets.
- [ ] **P7.** Decide frontend error tracking (see "Decisions to make"). If one is chosen: load
      its SDK after the first render, strip tokens from URLs and bodies (invitation, reset
      and verify links carry them), send nothing without a DSN, and allow its host in the
      CSP `connect-src`.
