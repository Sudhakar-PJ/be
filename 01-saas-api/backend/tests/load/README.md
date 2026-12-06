# Load test

A k6 load test that behaves like real users of the API, since there is no frontend yet. It
also checks the things that only break under concurrency or abuse: idempotency, optimistic
locking, cache invalidation, rate limits, refresh-token theft detection and bad input.

## Quick start (local)

```bash
# 1. API + worker running with mock email (never load test with real email)
EMAIL_PROVIDER=mock npm run dev
EMAIL_PROVIDER=mock npx tsx src/jobs/worker.ts

# 2. Test data: workspaces, users, projects, tasks, custom fields
npm run loadtest:seed

# 3. Run (k6 if installed, otherwise the grafana/k6 Docker image)
npm run loadtest                    # smoke: ~2 min, a handful of users
PROFILE=load npm run loadtest       # ~11 min, 75 users + bots

# 4. Remove the test data again
npm run loadtest:cleanup
```

Use a database you can throw away. The seed refuses `NODE_ENV=production` and asks for
`--yes` when the database isn't local.

A report is printed at the end and saved to `tests/load/results/<profile>-<time>.md`, with the
raw k6 JSON next to it. The run exits non-zero when a threshold fails, so it can gate CI.

## What it simulates

| Scenario | Who | What they do |
|---|---|---|
| `browse` | members and viewers | open the app, list projects, board with filters, search, custom-field filters, page 2, task detail, activity, relations, subtasks, people |
| `work` | members | create tasks (with an Idempotency-Key, sometimes retried like a flaky network), move them through statuses with optimistic locking, edit a task others edit too, link and split tasks |
| `admin` | owners and admins | workspace settings, project lifecycle (create, members, archive, delete, trash, restore), custom fields, access tokens, webhooks, export |
| `account` | anyone | profile, sessions, security log paging, sign out and in |
| `integrations` | CI scripts with personal access tokens | poll projects and tasks, update tasks, try a write their scopes don't allow (must be 403) |
| `probes` | load balancer / uptime monitor | `/ready`, `/health/live`, JWKS, OpenAPI |
| `edge` | one careful tester | the edge cases below, once when quiet and once at peak load |
| `abuse_*` | bots | credential stuffing, one IP flooding at 150 req/s, guessing invitation tokens |

Users pause between actions (think time) like people do. Each simulated user has its own
cookie jar, its own client IP (local runs) and refreshes its access token before it expires.

### Edge cases checked (`edge`)

- **Idempotency:** 5 parallel POSTs with the same key create exactly one task; a retry is replayed (`X-Cache-Lookup: HIT-IDEMPOTENT`); same key with a different body is 422.
- **Pagination:** walking every page finds every task with no duplicates while others write.
- **Optimistic locking:** 5 parallel PATCHes at one version give exactly one 200 and four 409s; a stale `If-Match` is 412, a malformed one 400.
- **Caching:** demoting a member is enforced on their very next request (membership cache invalidated); a revoked personal access token is 401 at once (token cache invalidated); an unknown token is 401.
- **Sessions:** replaying an old refresh token is 401 and revokes the newer one too.
- **Rate limits:** a FREE workspace gets 429 after 60 requests/min, with `Retry-After` and `RateLimit-*` headers, while other workspaces are unaffected; login is blocked after 20 attempts/min per IP while another IP can still sign in.
- **Bad input:** malformed JSON 400, body over 1MB 413, wrong types / bad UUID / bad limit 422, unknown route 404, missing or forged token 401, missing tenant header 400, SQL-looking search harmless, HTML/emoji stored verbatim. Never a 5xx.
- **Isolation:** another workspace's task is 404; another workspace's ID in `X-Tenant-ID` is 403.
- **Proxy:** on remote runs, warns if the API records a private IP as the client IP (then `trust proxy` is wrong and all users share one rate limit bucket).

## Profiles

| `PROFILE` | Shape | Use it to |
|---|---|---|
| `smoke` (default) | 6 users, ~2 min | check the test and the API work at all |
| `load` | ramp to 75 users, hold 8 min, bots at 4 min | normal busy day |
| `stress` | 1x, 2x, 3x of `load`, 3 min each | see where latency starts climbing |
| `spike` | 0.2x, jump to 3x in 20 s, back | sudden traffic (launch, a big customer logs in) |
| `soak` | 0.6x for `SOAK_DURATION` (default 1h) | memory leaks, connection leaks, queue backlog |
| `breakpoint` | keep adding users up to 10x over 20 min, abort on first broken threshold | find the ceiling |

## Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `BASE_URL` | `http://localhost:4000` | API to test |
| `PROFILE` | `smoke` | see above |
| `SCENARIOS` | all | e.g. `browse,edge` or `abuse,browse` |
| `VUS_SCALE` | `1` | multiply user counts (e.g. `0.3` for a small staging box) |
| `LATENCY_SCALE` | `1` | multiply latency budgets (e.g. `2` for a remote server) |
| `THINK_SCALE` | `1` | multiply think time (`0.5` = busier users) |
| `SPOOF_IPS` | `1` locally, `0` remotely | give each user its own fake IP via `X-Forwarded-For` |
| `ABUSE` | same as `SPOOF_IPS` | run the bot scenarios |
| `ABUSE_AT` | profile's | when the bots start |
| `EDGE_AUTH` | same as `SPOOF_IPS` | run the login brute-force edge case |
| `ALLOW_EMAIL` | off | also run signup, password reset, invitations, assignments. Only against `EMAIL_PROVIDER=mock` |
| `WEBHOOK_URL` | none | where webhooks are delivered (see below) |
| `SOAK_DURATION` | `1h` | hold time for `soak` |

Seed size: `LT_TENANTS` (10), `LT_USERS` per workspace (8), `LT_PROJECTS` (3), `LT_TASKS` per
project (40), `LT_FREE_SHARE` share of FREE workspaces (0.2).

### Webhooks

```bash
npm run loadtest:receiver                         # listens on :8099, GET /stats for counts
RECEIVER_FAIL_RATE=0.1 npm run loadtest:receiver  # answer 10% with 500 to exercise retries
WEBHOOK_URL=http://127.0.0.1:8099/hook npm run loadtest
```

The worker needs `ALLOW_PRIVATE_WEBHOOK_URLS=true` to deliver to a local address. Without
`WEBHOOK_URL`, subscriptions are still created and managed but paused at once, so nothing is
ever sent to someone else's server.

## Running against staging (Railway)

```bash
# seed the staging database once (from your machine, staging DATABASE_URL in the env)
npm run loadtest:seed -- --yes
BASE_URL=https://<staging-domain> PROFILE=load VUS_SCALE=0.3 LATENCY_SCALE=2 npm run loadtest
```

Things that are different remotely:

- **One IP.** Railway's proxy sets the real client IP, so every simulated user comes from
  your machine's IP. Per-IP limits then apply to the whole test: logins are 20/min (users
  sign in slowly at first, counted as `login retries`) and the whole test is capped at
  6000 requests/min. Bots and the brute-force check are off by default because they would
  lock your own simulated users out; enable with `ABUSE=1` / `EDGE_AUTH=1` only for a
  dedicated run.
- **Email.** Email-sending flows are skipped (the default). Staging sends real email through
  Resend, and its free plan allows 100 emails a day.
- **Small box.** On Railway's free plan (0.5 GB RAM per service) start with `VUS_SCALE=0.2`
  and raise it while watching memory. A sleeping service makes the first requests slow.
- **Clean up** with `npm run loadtest:cleanup -- --yes` against the staging database.

## Reading the report

- **Verdict FAIL** lists the broken thresholds. `server_errors` (5xx) must stay under 0.1%,
  `unexpected_status` under 1%, `checks` over 99%, `edge_case_passed` at 100%.
- **Unexpected responses** are printed during the run (`unexpected 409 (wanted 200) on ...`),
  the first three per endpoint and status.
- **429s** in normal journeys come from FREE workspaces (60 req/min for the whole workspace)
  and are counted, not failed. Many 429s on PRO workspaces mean the limits are too low.
- **503 load-shed** means the database pool queue was full: the API refused work instead of
  queueing it. Raise `DATABASE_POOL_MAX` or scale out.
- **Latency budgets** per endpoint are in `main.js` (`endpointBudgets`). Login is slow on
  purpose (Argon2).

## Known gaps the test shows

- Per-IP limits do not stop a botnet: credential stuffing spread over many IPs stays under
  20/min per IP. That needs protection in front of the API (Cloudflare or similar), or
  per-account throttling.
- The public invitation preview (`GET /invitations/:token`) only has the global per-IP
  limit (6000/min), so token guessing is not slowed down much. The tokens are long and
  random, so guessing is impractical, but a tighter limit would be cheap.
- `GET /trash` returns at most the 100 newest items, with no pagination.
