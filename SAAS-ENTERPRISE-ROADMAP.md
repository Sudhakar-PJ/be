# Project #1: Enterprise SaaS Backend Master Specification (Jira & Linear Grade)

> **Document Status:** Active Master Specification & Comprehensive Sprint Checklist  
> **Benchmark Standards:** **Jira Software**, **Linear**, **GitHub Projects**, and **GitLab**.  
> **Operating Mandate:** Zero ORMs, raw PostgreSQL (`pg`), Redis (`ioredis`), strict TypeScript (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`), Zod schema validation, RFC 9457 Problem Details error responses, and asynchronous BullMQ pipelines. PJ codes everything himself per Rule 1.

---

## Architectural Grounding & Domain Modeling

> **Architectural Law:** Before writing any migration SQL or TypeScript implementation file for a sprint, the mentor and learner reason through the system design, relational algebra, and threat models from first principles:
> 
> 1. **Relational Constraints & Invariants:** Define primary keys, foreign keys, cascade behaviors, and uniqueness guarantees.
> 2. **Threat Modeling & Edge Cases:** Identify timing attacks, replay attacks, concurrent race conditions, and privilege escalations.
> 3. **Distributed Mechanics:** Model caching strategies, token invalidation cascades, and asynchronous queue workers.
> 4. **Pedagogical Instruction:** Socratic analysis and deep real-world analogies (Stripe, GitHub, Linear) before typing code.

---

## Complete Enterprise Architectural Topology

```
                                    ┌────────────────────────────────────────────────────────┐
                                    │               ENTERPRISE SAAS PLATFORM                 │
                                    └───────────────────────────┬────────────────────────────┘
                                                                │
           ┌───────────────────────────────────┼────────────────┴───────────────────┼───────────────────────────────────┐
           ▼                                   ▼                                    ▼                                   ▼
┌─────────────────────┐             ┌─────────────────────┐              ┌─────────────────────┐             ┌─────────────────────┐
│ 1. IDENTITY & 2FA   │             │ 2. TEAMS & RBAC     │              │ 3. ADVANCED ISSUES  │             │ 4. COLLABORATION    │
│ • Global Users      │             │ • Organization Level│              │ • Epics & Subtasks  │             │ • S3/R2 Attachments │
│ • TOTP (Google/MS)  │             │   (Owner vs Admin)  │              │ • Custom Workflows  │             │ • Task Changelogs   │
│ • SMS/WhatsApp OTP  │             │ • Project Level     │              │ • Sprints & Cycles  │             │ • In-App Bell Inbox │
│ • Backup Codes      │             │   (Scoped Access)   │              │ • Custom Fields     │             │ • Live SSE Mesh     │
│ • Device Sessions   │             │ • Tokenized Invites │              │ • Blockers & DAG    │             │ • Stripe Billing    │
└─────────────────────┘             └─────────────────────┘              └─────────────────────┘             └─────────────────────┘
```

---

## Phase 0: Mandatory Pre-Sprint Code Audit Remediation & Hardening (Milestone 5.6)

> [!CAUTION]
> **MANDATORY PREREQUISITE BEFORE STARTING MILESTONE 5.8 (`0.21`–`0.24`) OR SPRINT 1:**  
> A senior code review audit of the core infrastructure revealed 7 critical security, concurrency, and RLS flaws (0.1–0.7). A second audit (2026-11-25) added Milestones 5.7 (0.8–0.20) and 5.8 (0.21–0.24). A third review (2026-12-02) uncovered open bugs in completed items plus process/scope gaps (**Milestone 5.7b: 0.25–0.31**). **Discuss and resolve 0.25–0.31 (with reproducing failing tests first) BEFORE starting 0.21 or Sprint 1.** Any AI assistant starting a session must begin with this checklist.

### Milestone 5.6 Checklist: Security, Concurrency & RLS Hardening

- [x] **0.1 RLS Enforcement & Dedicated Runtime Role:**
  - Audit revealed `rolbypassrls = true` on the database connection role (Neon/Postgres owner), meaning RLS was never enforced at the database level.
  - Create a dedicated non-superuser role (e.g. `app_runtime`) with `NOBYPASSRLS`.
  - Connect via `app_runtime` and add adversarial tests proving unauthorized cross-tenant queries/inserts without `SET LOCAL app.current_tenant` fail at the DB level.
  - Coupled PAT lookup fixed via `SECURITY DEFINER` function `resolve_pat_by_hash` and RLS-scoped `last_used_at` update (`withTenantTransaction`).
- [x] **0.2 Eliminate Webhook Cross-Tenant IDOR / BOLA:**
  - Audit revealed `webhook.repository.ts` queries (`findById`, `update`, `rotateSecret`, `delete`) only check `WHERE id = $1` without tenant isolation.
  - Fix: Enforce `WHERE id = $1 AND tenant_id = $2` on all webhook repository queries (`findById`, `findAll`, `findSubscribersForEvent`, `update`, `rotateSecret`, `delete`, `listDeliveries`, `recordDeliverySuccess`, `recordDeliveryFailure`). Verified with adversarial cross-tenant BOLA integration tests.
- [x] **0.3 Mount PAT Scopes on Tasks & Projects:**
  - Audit revealed `requireScope` is only mounted on webhooks; PATs with any scope can mutate tasks and projects.
  - Fix: Added `requireScope('tasks:read')` and `requireScope('tasks:write')` to `task.routes.ts`, and `requireScope('projects:read')` and `requireScope('projects:write')` to `project.routes.ts`. Standardized plural scope naming in `pat.ts` with backward-compatible aliases and write-implies-read normalization. Verified with 2 new adversarial integration tests in `tests/integration/pats-webhooks.test.ts`.
- [x] **0.4 Global API Rate Limiter & X-Forwarded-For Spoofing Defense:**
  - Audit revealed `apiRateLimiter` is unmounted in `app.ts` (only `/auth` is limited), and it blindly trusts `req.headers["x-forwarded-for"]`.
  - Fix: Configured Express `app.set('trust proxy', 1)`, safe IP extraction via sanitized `req.ip`, and mounted `apiRateLimiter` across `/api/v1` routes with health and metrics exemptions. Verified with IP-spoofing defense and route limit integration tests in `tests/integration/security-audit.test.ts`.
- [x] **0.5 Concurrency Race Fixes (Tokens, Task Numbers, Unique Keys):**
  - Fix refresh token family rotation race: `UPDATE sessions SET is_revoked = TRUE WHERE id = $1 AND is_revoked = FALSE RETURNING id;`. If `rowCount === 0`, trigger `revokeFamily` reuse detection.
  - Fix task number generation collision (`MAX(number)+1` race): Project row-level locking (`SELECT id FROM projects WHERE id = $1 AND tenant_id = $2 FOR UPDATE;`) within `withTenantTransaction`.
  - Catch Postgres unique constraint violation (`23505`) in `errorHandler.ts` and return RFC 9457 `409 Conflict` (`RESOURCE_CONFLICT`) instead of unhandled `500`. Verified with concurrent task numbering, concurrent token refresh, and unique key conflict tests in `tests/integration/tasks.test.ts` and `auth.test.ts`.
- [x] **0.6 Fix Audit Log Immutability Trigger (Unblock GDPR Erasure) & Wire Service:**
  - Audit revealed `trg_audit_logs_immutable` catches `ON DELETE CASCADE` and `ON DELETE SET NULL`, making deleting tenants or users impossible (breaking Sprint 14 GDPR).
  - Fix: Applied Migration 008 updating `prevent_audit_log_tampering()` to permit GDPR user anonymization (`actor_id = NULL` via `ON DELETE SET NULL`) and tenant purge (`ON DELETE CASCADE`), while strictly blocking manual modifications. Wired `auditService.recordEvent` into tasks, projects, and webhook lifecycle events. Verified with GDPR deletion and cascade tests in `tests/integration/security-audit.test.ts`.
- [x] **0.7 Operational Hygiene & Security Best Practices:**
  - Login timing equalization: Implemented dummy Argon2id verification when email is not found to prevent user enumeration.
  - Removed refresh token from response JSON bodies across signup, login, and refresh (strictly in `HttpOnly` cookie).
  - Validated `assigneeId` belongs to `tenant_members` in `createTask` and `updateTask`.
  - Closed `webhooksQueue` in `closeAllQueues`.
  - Removed leftover debug route `/api/v1/test-error`.

> [!WARNING]
> **Coupled with 0.1:** `src/middleware/authenticate.ts` looks up `personal_access_tokens` (FORCE RLS) with **no tenant context**. It only works today because the role bypasses RLS. The moment 0.1 lands, every PAT login fails. Fix the PAT lookup in the same change (e.g. a `SECURITY DEFINER` function that resolves `token_hash → (pat_id, tenant_id, user_id, scopes)`, or a non-RLS lookup table), and add a test for it.

### Milestone 5.7 Checklist: Second Audit Findings (Review 2026-11-25)

> Found in a second code audit. Also prerequisites for Sprint 1; 0.8–0.10 are the highest priority.

- [x] **0.8 Redis Failure Must Not Hang Requests:**
  - `src/config/redis.ts` sets `maxRetriesPerRequest: null` on the **app** client (copied from BullMQ). During a Redis outage, the JWT denylist `EXISTS` check waits forever → every authenticated request hangs.
  - Fix: Separated `appRedisOptions` (`maxRetriesPerRequest: 1`, `connectTimeout: 2000`, `commandTimeout: 500`) from BullMQ's `redisConnectionOptions` (`maxRetriesPerRequest: null`). Implemented fail-open on `rate-limiter.ts`, fail-closed (`503 ServiceUnavailableError`) on JWT denylist (`authenticate.ts`) and `idempotency.ts`. Enabled AOF persistence (`--appendonly yes --appendfsync everysec`), `redis-data` volume, and `--maxmemory-policy noeviction` in `docker-compose.yml`. Verified with blackhole TCP socket timeout and outage boundary tests in `tests/integration/security-audit.test.ts`.
- [x] **0.9 Transactional Outbox (Dual-Write Fix):**
  - Today: DB commit in one step, then webhook dispatch / BullMQ enqueue in another; failures are only logged (`webhook-dispatcher.service.ts`). Crash or Redis outage in between = event lost forever.
  - Fix: Added `outbox_events` table via Migration 009 with partial polling/lease indexes (`idx_outbox_pending_poll`, `idx_outbox_stale_processing`). Moved `webhook.fanout`, `job.task_assigned`, and `job.welcome_email` writes inside the domain `withTransaction`/`withTenantTransaction` calls (`project.service.ts`, `task.service.ts`, `auth.service.ts`). Built `OutboxRepository` (`FOR UPDATE SKIP LOCKED` + stale lease recovery) and `OutboxRelayService` with deterministic BullMQ `jobId` deduplication, exponential backoff retries, and worker polling (`worker.ts`). Verified crash-between-commit-and-enqueue, stale lease recovery, Redis retry backoff, and rollback atomicity in `tests/integration/pats-webhooks.test.ts` (84/84 tests passing, 0 unhandled errors).
- [x] **0.10 Atomic Signup:**
  - `auth.service.ts` inserts the user and the session in separate transactions → a failure leaves an orphan user whose email can never sign up again.
  - Fix: Wrapped `userRepository.create`, `sessionRepository.create`, and `outboxRepository.insert` inside one `withTransaction`. Verified with simulated session failure rollback test in `tests/integration/auth.test.ts`.
- [x] **0.11 Keyset Cursor Precision Bug:**
  - The cursor encodes `created_at` via `toISOString()` (millisecond precision) but Postgres stores microseconds → rows created in the same millisecond are skipped.
  - Fix: Added `getCursor` callback to `buildPaginatedResult` in `src/lib/pagination.ts` and selected full 6-digit microsecond UTC timestamp (`to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`) for cursor encoding in `task.repository.ts`. Verified by inserting 50 rows in a single SQL statement and paginating with `limit=7` across 8 pages with all 50 rows seen once (`tests/integration/tasks.test.ts`).
- [x] **0.12 Idempotency Key Scoping:**
  - `src/middleware/idempotency.ts` scopes keys by tenant only.
  - Fix: Scoped Redis keys by `(tenantId, actorId, method, normalizedRoute, idempotencyKey)`, hashed canonicalized request bodies (`canonicalizeJson`) with SHA-256 on both `PROCESSING` and `COMPLETED` records, and returned `422 Unprocessable Entity` (`IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`) on payload mismatch. Verified key-order insensitivity, `422` mismatch rejection, and per-user isolation in `tests/integration/tasks.test.ts`.
- [x] **0.13 Bounded Queries Everywhere:**
  - `webhook.controller.ts` uses `parseInt(limit)` with no upper bound or NaN check (`?limit=abc` → 500, `?limit=1000000` → everything). The project, PAT, and webhook list repositories have no `LIMIT` at all. The audit log uses OFFSET.
  - Fix: Added shared `paginationQueryFields` / `paginationQuerySchema` (`.int().min(1).max(100).default(20)`), `resolveKeysetParams`, and `buildKeysetPage` in `src/lib/pagination.ts`. Converted `project`, `pat`, `webhook`, `webhook_deliveries`, and `audit` repositories to microsecond-accurate bounded keyset pagination (zero `OFFSET`), mounted Zod validation on all list routes, and mounted `idempotency` on `POST /projects`, `POST /pats`, and `POST /webhooks`. Verified bounds (`422`), keyset pagination, and cross-route idempotency in `tests/integration/pats-webhooks.test.ts`, `tenant-projects.test.ts`, and `security-audit.test.ts`.
- [x] **0.14 Database Driver Hardening (`src/config/database.ts`):**
  - Set `statement_timeout`, `idle_in_transaction_session_timeout`, and `query_timeout` on the pool.
  - Fix: Configured `query_timeout: 15000` on `pg.Pool`, enforced transaction-local `statement_timeout` (`10s`) and `idle_in_transaction_session_timeout` (`15s`) via `set_config(..., true)` inside `executeInTransaction` (PgBouncer/Neon-pooler safe), preserved original errors and called `client.release(releaseError)` when `ROLLBACK` fails, and redacted raw `params` / Postgres error values from SQL logs (`paramCount` + `errorCode`). Verified in `tests/integration/database-hardening.test.ts`.
- [x] **0.15 Tenant-Safe Foreign Keys & FK Indexes:**
  - FKs reference `(id)`, not `(tenant_id, id)` → the DB can't stop a task, comment, or task_label from pointing at another tenant's row. Add `UNIQUE (tenant_id, id)` on parent tables and composite FKs `(tenant_id, project_id) REFERENCES projects(tenant_id, id)`.
  - Index the unindexed FK columns (`tasks.assignee_id`, `tasks.created_by`, `projects.created_by`, `comments.author_id`, `audit_logs.actor_id`, `webhook_subscriptions.created_by`). Otherwise user deletes and `ON DELETE SET NULL` cascades seq-scan.
  - Fix: Applied Migration `010_tenant-safe-fks-and-fk-indexes` (purging legacy mismatched rows, adding `UNIQUE (tenant_id, id)` on `projects`, `tasks`, `labels`, `webhook_subscriptions`, replacing 5 single-column FKs with composite `(tenant_id, ...)` FKs, and creating 8 FK indexes across `tasks`, `projects`, `comments`, `audit_logs`, `webhook_subscriptions`, `personal_access_tokens`, `auth_tokens`). Verified cross-tenant `23503` rejection and `pg_indexes` presence in `tests/integration/database-hardening.test.ts`.
- [x] **0.16 Task Update Event Correctness:**
  - The assignment notification fires on every PATCH containing `assigneeId`, even when unchanged, and uses `record.created_by` as the actor instead of the requesting user. The `task.updated` webhook has no `actorId`. Fire only on actual change, with the real actor.
  - Fix: Updated `taskRepository.updateWithOCC` (`src/modules/tasks/task.repository.ts`) to capture `previous_assignee_id` atomically via `WITH previous AS (SELECT tenant_id, id, assignee_id FROM tasks ... FOR UPDATE) UPDATE ... RETURNING ..., p.assignee_id AS previous_assignee_id`. Threaded `req.user!.id` from `task.controller.ts` into `updateTask` and `deleteTask` (`task.service.ts`) so `job.task_assigned` only fires when `assignee_id` actually changes to a new user and attributes the real actor across outbox, webhooks, and `audit_logs`. Verified in `tests/integration/tasks.test.ts` (all 20 tests passing).
- [x] **0.17 Unhandled Postgres Error Codes:**
  - Map `22P02` (invalid text representation), `23503` (FK violation), `23514` (check violation), and `40001`/`40P01` (serialization/deadlock) to proper RFC 9457 responses instead of 500.
  - Fix: Replaced the single `23505` branch in `src/middleware/errorHandler.ts` with a `Map<string, PgErrorMapping>` mapping `22P02` (`400 INVALID_INPUT_SYNTAX`), `23503` (`400 INVALID_REFERENCE`), `23505` (`409 RESOURCE_CONFLICT`), `23514` (`422 CONSTRAINT_VIOLATION`), `40001` (`409 TRANSACTION_CONFLICT` + `Retry-After: 1`), and `40P01` (`409 DEADLOCK_DETECTED` + `Retry-After: 1`), suppressing raw `pgErr.detail` from HTTP responses and logs. Verified against real Neon Postgres errors and simulated SQLSTATEs in `tests/integration/database-hardening.test.ts`.
- [x] **0.18 CI Pipeline & Isolated Test Database:**
  - Add `.github/workflows/ci.yml`: install → typecheck → lint → spin up Postgres + Redis service containers → run migrations → run tests → build Docker image.
  - Tests currently share the dev `DATABASE_URL` and use hard-coded slugs (`'task-corp'`) against unique indexes; signup users are never cleaned up. Use a dedicated test DB (or a per-run schema) with deterministic setup/teardown.
  - Add a `vitest.config.ts`, install `@vitest/coverage-v8`, and start writing **unit tests** for pure logic (`pagination.ts`, `pat.ts` scope algebra, `webhook-signature.ts`, the audit hash chain).
  - Add a migration step to deploy (a separate `migrate` job/container, not the app CMD).
  - Fix: Added `@vitest/coverage-v8`, `typecheck`/`test:unit`/`test:integration` scripts in `package.json`, V8 coverage config + `.env.test` loader in `vitest.config.ts`, 4 pure-logic unit test suites in `tests/unit/`, deterministic Postgres `TRUNCATE` + Redis `FLUSHDB`/`rl:*` cleanup in `tests/integration/global-setup.ts` and `setup.ts` (isolated on Neon `test` branch + local `saas-test-redis`), path-scoped GitHub Actions workflow `.github/workflows/01-saas-api-ci.yml`, and a one-shot `migrate` service in `01-saas-api/docker-compose.yml`.
- [x] **0.19 Server Timeouts & Edge Hygiene:**
  - Set `server.headersTimeout`, `server.requestTimeout`, `server.keepAliveTimeout` in `src/index.ts` (slowloris defense; keep `keepAliveTimeout` above the load balancer's idle timeout).
  - Move `/metrics` off the public API (separate port or auth).
  - The webhook SSRF guard is skipped outside production, and the DNS check is separate from `fetch` (a DNS-rebinding window). Run the guard in every environment and pin the resolved IP via a custom `undici` dispatcher `lookup`.
  - Fix: Configured `keepAliveTimeout = 65_000`, `headersTimeout = 66_000`, and `requestTimeout = 30_000` in `src/index.ts`; moved `/metrics` off `src/app.ts` onto a dedicated internal HTTP server (`METRICS_PORT=9100`) and updated `prometheus.yml` to scrape `app:9100`; added `ALLOW_PRIVATE_WEBHOOK_URLS` (default `false` in all environments) in `src/config/env.ts` and `webhook.service.ts`; implemented `createSsrfSafeAgent` with `undici` IP-pinning `lookup` in `src/services/webhook-delivery.service.ts`; verified with unit tests in `tests/unit/ssrf.test.ts`.
- [x] **0.20 Finish Milestone 6 Observability (spec'd but not built):**
  - The worker has no telemetry import and no metrics endpoint, and `prometheus.yml` scrapes only `app` → queue/email metrics are never collected. Instrument and scrape the worker.
  - Add Prometheus `rule_files` + Alertmanager, provisioned Grafana dashboards (RED + pool + queue depth), and ship logs to Loki (pino transport or promtail/alloy).
  - Define 2–3 SLOs (availability, p99 latency) with multi-window burn-rate alerts.
  - Fix: Instrumented `src/jobs/worker.ts` with OpenTelemetry (`./config/telemetry`) and a dedicated internal `/metrics` server (`WORKER_METRICS_PORT=9101`), added `saas-worker` scrape job + `rule_files` + `alertmanager` in `prometheus.yml`, created multi-window burn-rate SLO alerts (`99.9%` availability, `99% < 500ms` latency, plus `WorkerDown`/`DbPoolSaturated`/`WorkerJobFailureSpike`) in `docker/prometheus/rules/slo-alerts.yml`, added `alertmanager` (`docker/alertmanager/alertmanager.yml`), `promtail` (`docker/promtail/promtail-config.yml`), and provisioned Grafana RED/Pool/Queue dashboard (`docker/grafana/provisioning/dashboards/saas-api-overview.json`) in `docker-compose.yml`. Validated via `docker compose config --quiet`, `typecheck`, `lint`, and `test:unit`.

### Milestone 5.7b: Third Audit — Open Bugs, Hardening & Process Rules (Review 2026-12-02 — DO BEFORE 0.21 & SPRINT 1)

> [!WARNING]
> Discuss and resolve all items below before starting Milestone 5.8 (`0.21`) or Sprint 1. Every bug fix MUST follow **Red-Green Definition of Done**: write a failing test that reproduces the bug first, then apply the fix and verify green.

- [x] **0.25 Idempotency In-Flight Lock & Transient Error Exclusion (`src/middleware/idempotency.ts`):**
  - Bug: The `SET NX EX` lock writes `{"status":"PROCESSING"}` with **no `requestHash`**, and the middleware checks `existingRecord.requestHash !== requestHash` before `existingRecord.status === "PROCESSING"`. Concurrent identical retries see `undefined !== requestHash` and receive `422 IDEMPOTENCY_KEY_PAYLOAD_MISMATCH` instead of `409 IDEMPOTENCY_IN_FLIGHT` (the `409` branch is dead code).
  - Bug: `res.statusCode < 500` caches all `4xx` responses—including transient `401` and `429`—for 24 hours.
  - Fix & Test: Stored `requestHash` in the initial `PROCESSING` lock, excluded `401`/`408`/`429` (and `5xx`) from caching while releasing the lock, and verified with adversarial tests in `tests/integration/tasks.test.ts` (2026-12-04).
- [x] **0.26 Rate Limiter Pre-Auth / Post-Auth Split (`src/app.ts`, `src/middleware/rate-limiter.ts`):**
  - Bug: `apiRateLimiter` is mounted before `authenticate`, so `req.user` and `req.auth` are always unset. `defaultKeyGenerator` falls back to hashing unverified `Authorization: Bearer <token>` headers (`jwt:<hash>` / `pat:<hash>`). Sending random tokens on each request gives a fresh bucket every time (bypassing rate limiting), and random `pat_live_...` tokens also force a Postgres `resolve_pat_by_hash` lookup per request.
  - Fix & Test: Split into `ipKeyGenerator` (pre-auth `apiRateLimiter` & `authRateLimiter`) and `identityKeyGenerator` (post-auth `authenticatedRateLimiter` invoked inside `authenticate`), and verified with adversarial random `Bearer` / `pat_live_*` test in `tests/integration/security-audit.test.ts` (2026-12-04).
- [x] **0.27 Graceful Shutdown Drain & Readiness Gate (`src/index.ts`, `src/modules/health/health.service.ts`):**
  - Bug: `server.close` and `metricsServer.close` share the same `Promise` `resolve`. `metricsServer` closes almost instantly, resolving early and calling `closeDatabasePool()` / `closeRedisConnection()` while API requests are still in flight.
  - Bug: `/ready` (`healthService.checkReadiness()`) ignores `isShuttingDown`, so load balancers keep routing traffic during drain.
  - Fix & Test: Extracted `createGracefulShutdown` (`src/lib/shutdown.ts`) using `Promise.all` across `[server, metricsServer]` with `closeIdleConnections?.()` before draining DB/Redis/OTel, added `HealthService.setShuttingDown` returning `unhealthy` (`503`), and verified in `tests/unit/shutdown.test.ts` (2026-12-04).
- [x] **0.28 Local Dev RLS Parity & Runtime Role Password Hygiene (`.env.example`, `migrations/007_rls-runtime-role-and-pat-lookup.up.sql`):**
  - Bug: `.env.example` connects as superuser `postgres` (which bypasses `FORCE ROW LEVEL SECURITY`) and lacks separate `MIGRATION_DATABASE_URL` vs `DATABASE_URL` (`app_runtime`). Local dev runs with tenant isolation effectively switched off until CI.
  - Bug: Migration `007` hardcodes `PASSWORD 'CHANGE_ME_LOCAL_RUNTIME_PASSWORD'` in git (and CI uses it directly).
  - Fix & Test: Separated `MIGRATION_DATABASE_URL` and `app_runtime` `DATABASE_URL` with rotation docs in `.env.example`, added `envSchema.superRefine` rejecting `CHANGE_ME_LOCAL_RUNTIME_PASSWORD` in `NODE_ENV=production`, and verified in `tests/unit/env-hygiene.test.ts` (2026-12-04).
- [x] **0.29 Vitest Config Separation & Stale Workspace Cleanup (`vitest.config.ts`, `01-saas-api/`):**
  - Issue: `vitest.config.ts` wires `tests/integration/global-setup.ts` and `tests/integration/setup.ts` globally for all runs (relying on `process.argv` substring checks to skip DB/Redis for unit tests) and triggers a Vite CJS/ESM loader warning. Stale pre-restructure `01-saas-api/node_modules` and `01-saas-api/dist` also remain outside `backend/`.
  - Fix & Test: Migrated to ESM `vitest.config.mts` with isolated `unit` and `integration` `projects`, verified `01-saas-api/node_modules` and `dist` are removed, and confirmed `npm run test:unit` passes cleanly (2026-12-04).
- [x] **0.30 Smaller Hardening Items:**
  - `src/middleware/authenticate.ts`: Required `"Bearer "` (with trailing space) instead of `"Bearer"`, and throttled PAT `last_used_at` updates (60s in-memory + SQL `INTERVAL '1 minute'` guard).
  - `src/modules/outbox/outbox.repository.ts` & `src/services/outbox-relay.service.ts`: Aligned stale lease to `120 seconds` (> `50 × 2s = 100s` batch worst-case), added hourly `pruneProcessed(7)` cleanup, and added `outbox_events_failed_total` metric + `OutboxEventsFailed` Prometheus alert.
  - `src/services/webhook-delivery.service.ts`: Expanded `isPrivateOrReservedIp` to block multicast (`224.0.0.0/4`), reserved (`240.0.0.0/4`), benchmarking (`198.18.0.0/15`), NAT64 (`64:ff9b::/96`), and IPv6 multicast (`ff00::/8`). Verified via `tests/unit/hardening-030.test.ts` & `tests/unit/ssrf.test.ts` (2026-12-04).
- [x] **0.31 Process & Scope Discipline (Active Immediately):**
  - **Red-Green Definition of Done:** Enforced across `0.25`–`0.30` (reproducing failing test first -> fix -> green).
  - **Commit Hygiene:** Use descriptive Conventional Commits (e.g., `fix(idempotency): store requestHash in in-flight lock`) instead of generic `"changes"` commits.
  - **Project #1 Scope Cap:** After Milestone 5.8, lock Project #1 to **3–4 high-signal sprints** rather than all 15, so Projects #2–#10 get full focus.

### Milestone 5.8: Foundational Skills Not Yet Practiced (do after 5.7b, before or alongside Sprint 1)

- [x] **0.21 Read-Through Caching (cache-aside):** Implemented `cacheAside` / `invalidateCache` (`src/lib/cache.ts`) with TTL + jitter, single-flight stampede protection, short-TTL negative caching, and Redis fail-open; wired into `requireTenant` (`src/middleware/tenant.ts`), `authenticatePat` (`src/middleware/authenticate.ts`), and `PatService.revokePat` invalidation. Verified via `tests/unit/cache-aside.test.ts` and `tests/integration/pats-webhooks.test.ts` (2026-12-04).
- [x] **0.22 JWT Key Rotation:** Added `kid`, `iss`, and `aud` claims to `signAccessToken`, dual-key verification (`JWT_ACCESS_PREVIOUS_PUBLIC_KEY` + `JWT_PREVIOUS_KEY_ID`) in `verifyAccessToken`, and `GET /.well-known/jwks.json` exposing active RSA JWKs (`getPublicJwks`). Verified key rotation without logging users out in `tests/unit/jwt-rotation.test.ts` (2026-12-04).
- [x] **0.23 Secrets at Rest:** Implemented AES-256-GCM envelope encryption (`src/lib/envelope-encryption.ts`) with per-record 256-bit DEKs, AAD binding (`tenantId:subscriptionId`), `ENCRYPTION_MASTER_KEY` production guard (`src/config/env.ts`), Migration `011` widening `webhook_subscriptions.secret` to `TEXT`, and wired encrypt/decrypt into `webhook.service.ts` & `webhook-delivery.service.ts`. Verified in `tests/unit/envelope-encryption.test.ts` (2026-12-04).
- [x] **0.24 Conditional Requests (nice-to-have):** Mapped task `version` to `ETag: "v<version>"` on `POST`, `GET`, and `PATCH /api/v1/tasks/:id`, and `If-Match` parsing returning `412 Precondition Failed` (`PRECONDITION_FAILED`) on stale updates while preserving `409` for `body.version`. Verified in `tests/integration/tasks.test.ts` (2026-12-04).

---

## Scope Recommendation for the 15 Sprints (Review 2026-11-25)

> The 15 sprints add up to a full Jira clone. Several sprints are mostly CRUD with little new to learn, or duplicate later projects. Focus Project #1 on sprints that teach new concepts, and defer the rest so Project #1 doesn't consume the time budget of Projects #2–#5.

| Sprint | Recommendation | Reason |
|---|---|---|
| 1 Identity lifecycle | **Keep** | Token lifecycles, timing-safe flows, session revocation |
| 2 MFA | **Keep (TOTP + backup codes)**, defer SMS/WhatsApp | TOTP/HOTP crypto is the lesson; SMS is provider glue |
| 3 Workspaces & invites | **Keep** | Invariants (last-owner), atomic acceptance, token design |
| 4 Two-tier authz | **Keep** | RLS policies driven by membership, policy performance |
| 5 Epics/subtasks | Keep, slim | Recursive CTEs for hierarchy rollups |
| 6 DAG + custom fields | **Keep** | Cycle detection via recursive CTE, JSONB + GIN, dynamic validation |
| 7 Sprints & burndown | Defer | Mostly CRUD + GROUP BY |
| 8 Worklogs | Defer | One atomic increment |
| 9 Activity & mentions | **Keep** | Field-diff capture, fan-out of notifications |
| 10 S3 attachments | Defer → covered in Project #4 | Presigned URLs taught there in depth |
| 11 Notification center | Defer | CRUD; the fan-out lesson lives in Sprint 9 |
| 12 SSE realtime | Defer → covered in Project #2 | Redis pub/sub + persistent connections taught there |
| 13 Stripe billing | Defer → covered in Project #3 | Inbound webhooks, payment state machines taught there |
| 14 Export & GDPR | **Keep** | Erasure vs immutable hash-chained audit log, a real conflict between requirements |
| 15 Public API & OpenAPI | **Keep** | Contract-first APIs, tiered limits |

### Proposed New Sprint: OAuth 2.0 / OpenID Connect & SSO (slot after Sprint 2)

*Enterprise SaaS customers expect "Sign in with Google/Microsoft" and SSO more than SMS OTP.*

- [x] **N.1** OIDC Authorization Code flow with PKCE as a **client** (`src/modules/auth/oidc.service.ts`): `state` (Redis atomic `GETDEL`) + `nonce` validation, ID token RS256 verification via provider JWKS (`crypto.createPublicKey({ format: "jwk" })`), and `email_verified === true` account linking.
- [x] **N.2** Applied Migration `014_oidc-sso-identities` creating `user_identities (user_id, provider, provider_subject, UNIQUE(provider, provider_subject))` and making `users.password_hash` nullable.
- [x] **N.3** Tenant-level SSO enforcement (`tenants.sso_required`, `tenants.allowed_sso_domains`) enforced in `requireTenant` (`src/middleware/tenant.ts`) using `authMethod: "oidc"` JWT claim.
- [x] **N.4** Study only (no build): SAML 2.0 vs OIDC, SCIM user provisioning.
- [x] **N.5** Adversarial tests: Verified PKCE OIDC flow, `state` replay CSRF blocking, `nonce` mismatch rejection, unverified email account takeover blocking, and `sso_required` enforcement in `tests/integration/sprint2b-oidc.test.ts` (2026-12-05).

---

## Phase 1: Identity, Multi-Factor Authentication (MFA/2FA) & Security

### Sprint 1: Identity Lifecycle, Password Reset & Session Tracking
*Ensures secure user onboarding, self-service recovery, and visibility over active devices.*

- [x] **1.1 Database Migration (Identity & Sessions):**
  - Extended `users` (`timezone`, `locale`, `avatar_url`) and `sessions` (`device_name`, `last_active_at`, `idx_sessions_user_active`) via Migration `012_sprint1-identity-lifecycle`, reusing `auth_tokens` from Migration `001` (2026-12-05).
- [x] **1.2 Email Verification Loop:**
  - `POST /api/v1/auth/resend-verification` (Rate-limited, enumeration-safe, generates CSPRNG token, enqueues BullMQ email via transactional outbox).
  - `POST /api/v1/auth/verify-email` (Atomically consumes single-use token hash, marks `is_verified = true`).
- [x] **1.3 Self-Service Password Reset ("Forgot Password"):**
  - `POST /api/v1/auth/forgot-password` (Public, enumeration-safe, 1-hour expiration token, enqueues BullMQ email via outbox).
  - `POST /api/v1/auth/reset-password` (Atomically consumes token, Argon2id re-hashes new password, revokes all `sessions`, and sets `denylist:user_before:<userId>` in Redis with millisecond `issuedAtMs` cutoff).
- [x] **1.4 User Profile & Settings:**
  - `GET /api/v1/users/me` (Profile details, global metadata).
  - `PATCH /api/v1/users/me` (Update `fullName`, `avatarUrl`, `timezone`, `locale`).
  - `POST /api/v1/users/me/change-password` (Verifies current password via Argon2id before updating and revoking all sessions + JWTs).
- [x] **1.5 Active Session & Device Manager:**
  - `GET /api/v1/users/me/sessions` (Lists active logged-in devices with IP, user agent, device name, and last active timestamp).
  - `DELETE /api/v1/users/me/sessions/:id` (Revokes a specific remote session owned by caller).
  - `DELETE /api/v1/users/me/sessions/other` (Revokes all active sessions except the current device).
- [x] **1.6 Automated Integration Tests:**
  - Verified email verification replay blocking, password reset cascade revoking sessions + active JWTs, profile updates, change-password, and multi-device session management in `tests/integration/sprint1-identity.test.ts` (2026-12-05).

---

### Sprint 2: Multi-Factor Authentication Engine (TOTP, SMS/WhatsApp & Backup Codes)
*Provides enterprise-grade multi-factor security compliant with SOC2/ISO27001 requirements.*

- [x] **2.1 Database Migration (MFA Credentials):**
  - Applied Migration `013_sprint2-mfa-totp-and-backup-codes` creating `user_mfa_settings` (`totp_secret_encrypted` AES-256-GCM envelope), `user_backup_codes` (SHA-256 hashes + partial lookup index), and `tenants.enforce_2fa` (2026-12-05).
- [x] **2.2 Authenticator App (TOTP - RFC 6238):**
  - Built zero-dependency RFC 6238/4226 TOTP engine (`src/lib/totp.ts`) with Base32 secrets, `otpauth://` URIs, ±30s drift tolerance, and Redis `SET NX EX 90` same-window replay prevention (`src/modules/auth/mfa.service.ts`).
  - Wired `POST /api/v1/auth/mfa/totp/setup`, `POST /api/v1/auth/mfa/totp/enable`, and `POST /api/v1/auth/mfa/totp/disable`.
- [ ] **2.3 Phone OTP (SMS & WhatsApp Delivery):** *(Deferred per Scope Recommendation — provider glue)*
- [x] **2.4 Emergency Backup Recovery Codes:**
  - `POST /api/v1/auth/mfa/backup-codes/generate` generates 10 single-use `xxxx-xxxx-xxxx` codes, stores SHA-256 hashes in `user_backup_codes`, and returns plain codes once.
- [x] **2.5 Two-Step Authentication Cascade in Login:**
  - Updated `POST /api/v1/auth/login` to return `{ mfaRequired: true, mfaToken }` (`audience: "saas-api-mfa"`, `purpose: "mfa_challenge"`, 5m expiry) without issuing API tokens.
  - Wired `POST /api/v1/auth/mfa/verify` accepting `mfaToken` + (`totpCode` OR `backupCode`).
- [x] **2.6 Organization-Level 2FA Enforcement Policy:**
  - Updated `requireTenant` (`src/middleware/tenant.ts`) to cache `enforce_2fa` and block non-2FA members with `403 Forbidden` (`MFA_SETUP_REQUIRED`).
- [x] **2.7 Automated Integration Tests:**
  - Verified RFC 6238 test vectors (`tests/unit/totp.test.ts`), encrypted secret storage, same-window TOTP replay blocking, `mfaToken` Bearer rejection, single-use backup codes, and `enforce_2fa` tenant enforcement in `tests/integration/sprint2-mfa.test.ts` (2026-12-05).

---

## Phase 2: Organization Workspaces, Teams & Two-Tier Authorization

### Sprint 3: Organization Workspaces & Cryptographic Team Invites
*Transitions from test-seeded multi-tenancy to self-service organization lifecycle.*

- [x] **3.1 Database Migration (Workspace Invitations & Lifecycle):**
  - Applied Migration `015_sprint3-workspaces-and-invitations` adding `tenants.avatar_url`, `tenants.deleted_at`, RLS-protected `tenant_invitations` (with partial unique index on `(tenant_id, LOWER(email)) WHERE status = 'PENDING'`), and `SECURITY DEFINER` `resolve_invitation_by_hash` (2026-12-05).
- [x] **3.2 Workspace Provisioning & Directory API:**
  - `POST /api/v1/tenants` (atomic workspace + `OWNER` membership), `GET /api/v1/tenants`, `GET /api/v1/tenants/:id` (with member/project counts), and `PATCH /api/v1/tenants/:id` (`ADMIN+`).
- [x] **3.3 Cryptographic Team Invitations Engine:**
  - `POST /api/v1/tenants/:id/invitations`, `GET /api/v1/tenants/:id/invitations`, `DELETE /api/v1/tenants/:id/invitations/:inviteId`, public `GET /api/v1/invitations/:token`, and email-matched `POST /api/v1/invitations/:token/accept` with cache invalidation.
- [x] **3.4 Role Management & Anti-Escalation Safeguards:**
  - `GET /api/v1/tenants/:id/members`, `PATCH /api/v1/tenants/:id/members/:userId` (`OWNER`), `DELETE /api/v1/tenants/:id/members/:userId` (`OWNER`), and `POST /api/v1/tenants/:id/transfer-ownership` with `FOR UPDATE` row-locking enforcing the last-`OWNER` invariant.
- [x] **3.5 Automated Integration Tests:**
  - Verified workspace provisioning, invitation replay/cross-account blocking, concurrent last-`OWNER` race defense, and ownership transfer in `tests/integration/sprint3-workspaces.test.ts` (2026-12-05).

---

### Sprint 4: Two-Tier Authorization & Project-Level Memberships
*Compartmentalizes projects so users only see and query projects they are explicitly assigned to.*

- [x] **4.1 Database Migration (Project Memberships & Scoped RLS):**
  - Applied Migration `016_sprint4-project-memberships-and-rls` adding `project_members` (with composite FK + RLS), `projects.lead_id`, `projects.status` (`ACTIVE`/`ARCHIVED`), `projects.visibility` (`WORKSPACE`/`PRIVATE`), and updated Two-Tier RLS policies on `projects` and `tasks` backed by transaction-local `app.current_user` & `app.current_tenant_role` (`src/config/database.ts`, `src/lib/context.ts`) (2026-12-05).
- [x] **4.2 Project Membership Management Endpoints:**
  - `POST /api/v1/projects/:id/members`, `DELETE /api/v1/projects/:id/members/:userId`, and `GET /api/v1/projects/:id/members`.
- [x] **4.3 Project Lifecycle & Archival:**
  - Updated `PATCH /api/v1/projects/:id` (`leadId`, `visibility`) and added `POST /api/v1/projects/:id/archive` & `POST /api/v1/projects/:id/unarchive`.
- [x] **4.4 Automated Integration Tests:**
  - Verified PostgreSQL Two-Tier RLS isolation for `PRIVATE` projects & tasks, archival/unarchival, and member removal in `tests/integration/sprint4-two-tier-authz.test.ts` (2026-12-05).

---

## Phase 3: The Jira / Linear Issue Tracking Engine

### Sprint 5: Issue Hierarchy (Epics & Subtasks), Assignees & Scheduling
*Upgrades simple tasks into Jira/Linear-grade issues with parent-child rollups and ownership.*

- [x] **5.1 Database Migration (Issue Hierarchy & Ownership):**
  - Applied Migration `017_sprint5-issue-hierarchy` adding `issue_type` (`EPIC`, `TASK`, `BUG`, `SUBTASK`), `parent_task_id` with tenant-safe & project-safe composite FK (`fk_tasks_tenant_project_parent` `ON DELETE CASCADE`), `start_date`, `due_date`, `estimated_hours`, `logged_hours`, hierarchy/date `CHECK` constraints, and partial indexes (`idx_tasks_parent`, `idx_tasks_tenant_assignee`, `idx_tasks_tenant_due_date`) (reusing existing `assignee_id` and `created_by` reporter) (2026-12-05).
- [x] **5.2 Issue Hierarchy & Subtask APIs:**
  - `GET /api/v1/tasks/:id/subtasks` (`findSubtasksWithRollup` using a `WITH RECURSIVE` descendant CTE returning `{ parentId, progress: { total, done, canceled, percentComplete }, items }`).
- [x] **5.3 Task Scheduling & Workflows:**
  - Enforced `hasOpenDescendants` recursive guard blocking parent closure (`DONE`) while child tasks remain open (`409 OPEN_SUBTASKS_EXIST`), plus `wouldCreateCycle` recursive ancestor check blocking circular reparenting (`409 CIRCULAR_HIERARCHY_DETECTED`).
- [x] **5.4 Multi-Dimensional Query Filtering:**
  - Extended `GET /api/v1/tasks` with `?assignee=me|unassigned|<uuid>`, `?reporter=<uuid>`, `?issueType=EPIC|TASK|BUG|SUBTASK`, `?parentTaskId=<uuid>`, `?dueBefore=...`, and `?dueAfter=...`.
- [x] **5.5 Automated Integration Tests:**
  - Verified hierarchy validation, 3-level recursive rollup, parent closure guard, circular reparenting detection, multi-dimensional filtering, and cascade deletion in `tests/integration/sprint5-hierarchy.test.ts` (7/7 passing, 2026-12-05).

---

### Sprint 6: Issue Dependencies, Blockers & Custom Fields Engine
*Prevents circular project blockers and provides customizable metadata schemas per organization.*

- [x] **6.1 Database Migration (Dependencies & Custom Fields):**
  - Applied Migration `018_sprint6-relations-and-custom-fields` creating RLS-protected `task_relations` (tenant-safe composite FKs, self-link check, unique edge constraint) and `custom_field_definitions` (partial unique keys for tenant-wide & project-scoped `field_key`s), adding `tasks.custom_field_values JSONB NOT NULL DEFAULT '{}'::jsonb` with `GIN (jsonb_path_ops)` index, and granting `app_runtime` DML permissions (2026-12-05).
- [x] **6.2 Directed Acyclic Graph (DAG) Blocker Cycle Detection:**
  - `POST /api/v1/tasks/:id/relations`, `GET /api/v1/tasks/:id/relations`, and `DELETE /api/v1/tasks/:id/relations/:relationId` (`src/modules/tasks/task-relation.repository.ts`, `task.service.ts`) using `pg_advisory_xact_lock` + `WITH RECURSIVE` reachability over normalized `BLOCKS`/`BLOCKED_BY` edges (`400 CIRCULAR_DEPENDENCY_DETECTED`).
- [x] **6.3 Custom Fields Definition & Storage APIs:**
  - Built `src/modules/custom-fields/` (`POST /api/v1/custom-fields`, `GET /api/v1/custom-fields`, `DELETE /api/v1/custom-fields/:id`) and wired `validateTaskCustomFields` into `createTask`/`updateTask` plus JSONB `||` merge and GIN `@>` filtering (`?customField=...`) in `listTasks`.
- [x] **6.4 Automated Integration Tests:**
  - Verified multi-hop DAG cycle prevention (`BLOCKS` & `BLOCKED_BY`), cycle-breaking delete, dynamic custom field type/required validation, partial JSONB merge, and GIN `@>` filtering in `tests/integration/sprint6-relations-custom-fields.test.ts` (3/3 passing, 2026-12-05).

---

### Sprint 7: Sprints, Milestones & Scrum/Kanban Cycles
*Enables agile release management, velocity tracking, and burndown data.*

- [ ] **7.1 Database Migration (Sprints):**
  - Table: `sprints`:
    - `id UUID PRIMARY KEY`, `tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE`
    - `project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE`
    - `name VARCHAR(100) NOT NULL`, `sprint_number INT NOT NULL`
    - `start_date TIMESTAMPTZ`, `end_date TIMESTAMPTZ`
    - `goal TEXT`, `status VARCHAR(20) NOT NULL DEFAULT 'PLANNED' CHECK (status IN ('PLANNED', 'ACTIVE', 'COMPLETED'))`
    - `created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP`
  - Add to `tasks`: `sprint_id UUID REFERENCES sprints(id) ON DELETE SET NULL`, `story_points INT`.
- [ ] **7.2 Sprint Lifecycle Management:**
  - `POST /api/v1/projects/:id/sprints` (Create planned sprint).
  - `POST /api/v1/sprints/:id/start` (Starts sprint; enforces invariant: only 1 active sprint per project).
  - `POST /api/v1/sprints/:id/complete` (Completes sprint; moves incomplete tasks to backlog or next sprint).
- [ ] **7.3 Sprint Metrics & Burndown Data:**
  - `GET /api/v1/sprints/:id/burndown` (Calculates ideal vs actual burn of story points/tasks over time).
- [ ] **7.4 Automated Integration Tests:**
  - Test single-active-sprint invariant and rollover mechanics.

---

### Sprint 8: Time Tracking & Worklogs
*Provides accountability for consulting, agencies, and enterprise capacity planning.*

- [ ] **8.1 Database Migration (Worklogs):**
  - Table: `task_worklogs`:
    - `id UUID PRIMARY KEY`, `tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE`
    - `task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE`
    - `user_id UUID NOT NULL REFERENCES users(id)`
    - `time_spent_seconds INT NOT NULL CHECK (time_spent_seconds > 0)`
    - `started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP`
    - `description TEXT`, `created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP`
- [ ] **8.2 Worklog Endpoints & Rollup Trigger:**
  - `POST /api/v1/tasks/:id/worklogs` (Logs time; atomically increments `logged_hours` on parent task).
  - `GET /api/v1/tasks/:id/worklogs` (Lists time logs for task).
  - `DELETE /api/v1/worklogs/:id` (Decrements `logged_hours`).
- [ ] **8.3 Automated Integration Tests:**
  - Test atomic hour aggregation and validation.

---

## Phase 4: Collaboration, Communication & Media

### Sprint 9: Human-Readable Changelogs, Mentions & Activity Stream
*Provides full visibility into who changed what, with automated team mention notifications.*

- [x] **9.1 Database Migration (Activity Feed):**
  - Applied Migration `019_sprint9-task-activities` creating RLS-protected `task_activities` (tenant-safe composite FK to `tasks`, nullable `actor_id` with `ON DELETE SET NULL` for GDPR erasure, keyset index `idx_task_activities_task`, partial `idx_task_activities_actor_id`, and `app_runtime` DML grants) (2026-12-05).
- [x] **9.2 Automated Change Interceptor / Audit Service:**
  - Expanded `TaskRepository.updateWithOCC` `WITH previous AS (...)` CTE to return atomic before/after snapshots, wired `computeTaskFieldDiffs` + `TaskActivityRepository.insertMany` into `createTask`/`updateTask`, and exposed keyset-paginated `GET /api/v1/tasks/:id/activity`.
- [x] **9.3 Mentions Parsing Engine:**
  - Built `extractMentionTokens` (`src/lib/mentions.ts`) and workspace-scoped `resolveMentionedMembers` (`tenant_members` join, excluding self/outsiders), recording `USER_MENTIONED` activities and `task.mentioned` outbox events.
  - Verified in `tests/integration/sprint9-activity-mentions.test.ts` (2/2 passing, 2026-12-05).

---

### Sprint 10: Direct-to-Storage Attachments (S3 / Cloudflare R2 Presigned URLs)
*Zero-memory buffering file upload engine for screenshots, design assets, and logs.*

- [ ] **10.1 Database Migration (Attachments):**
  - Table: `attachments`:
    - `id UUID PRIMARY KEY`, `tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE`
    - `task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE`
    - `uploaded_by UUID NOT NULL REFERENCES users(id)`
    - `file_name VARCHAR(255) NOT NULL`, `file_size_bytes BIGINT NOT NULL`
    - `mime_type VARCHAR(100) NOT NULL`, `storage_key VARCHAR(500) NOT NULL UNIQUE`
    - `created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP`
- [ ] **10.2 Presigned S3/R2 Storage Integration:**
  - Integrate AWS SDK v3 S3 client (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`).
  - `POST /api/v1/tasks/:id/attachments/presign`:
    - Validates file extension, mime type, and 25MB maximum size.
    - Generates short-lived (15 min) S3 PUT presigned URL.
  - `POST /api/v1/tasks/:id/attachments/complete`:
    - Confirms client upload, creates record in `attachments`, logs entry to `task_activities`.
  - `GET /api/v1/attachments/:id/download`:
    - Generates secure S3 GET presigned download URL with `Content-Disposition`.
  - `DELETE /api/v1/attachments/:id`:
    - Removes metadata and enqueues background job to delete binary from S3 bucket.

---

### Sprint 11: In-App Notification Center & User Alert Preferences
*Ensures users never miss critical updates or assignments.*

- [ ] **11.1 Database Migration (Notifications & Preferences):**
  - Table: `notifications`:
    - `id UUID PRIMARY KEY`, `tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE`
    - `user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`
    - `actor_id UUID REFERENCES users(id)`
    - `type VARCHAR(50) NOT NULL` (`TASK_ASSIGNED`, `MENTIONED`, `COMMENT_ADDED`, `PROJECT_ADDED`, `STATUS_CHANGED`)
    - `entity_type VARCHAR(30) NOT NULL` (`TASK`, `PROJECT`, `COMMENT`)
    - `entity_id UUID NOT NULL`
    - `title VARCHAR(255) NOT NULL`, `message TEXT NOT NULL`
    - `is_read BOOLEAN NOT NULL DEFAULT FALSE`, `read_at TIMESTAMPTZ`
    - `created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP`
  - Table: `user_notification_preferences (user_id UUID PK, email_on_assignment BOOLEAN, email_on_mention BOOLEAN, in_app_sound BOOLEAN)`.
- [ ] **11.2 Notification Endpoints:**
  - `GET /api/v1/notifications` (Returns paginated inbox, supports `?unread=true` filter and includes unread count badge).
  - `PATCH /api/v1/notifications/:id/read` (Marks single item as read).
  - `PATCH /api/v1/notifications/read-all` (Marks all items read for current user in current tenant).
  - `DELETE /api/v1/notifications/:id` (Dismisses notification).
- [ ] **11.3 Event Dispatcher Pipeline:**
  - Hooks into task assignment, mentions, and project additions to dispatch both in-app notification rows and asynchronous BullMQ emails.

---

### Sprint 12: Real-Time Event Gateway (Server-Sent Events / WebSockets)
*Enables instant collaborative sync across multiple browser tabs without polling.*

- [ ] **12.1 Redis Pub/Sub Event Mesh:**
  - Build central Redis event publisher and subscriber service (`src/lib/realtime.ts`).
  - Scoped pub/sub channels: `tenant:<tenantId>:events` and `project:<projectId>:events`.
- [ ] **12.2 Server-Sent Events (SSE) Stream Endpoint:**
  - `GET /api/v1/realtime/stream` (Keeps long-lived HTTP connection open with standard HTTP chunking, sends periodic 15-second heartbeat ping comments).
  - Client sends `Authorization: Bearer <JWT>` and `X-Tenant-ID`.
  - Distributes events in real-time: `task.created`, `task.updated`, `task.assigned`, `comment.created`, `notification.new`.
- [ ] **12.3 Connection Manager & Graceful Shutdown:**
  - Closes active client sockets on server SIGTERM/SIGINT without orphan connection leaks.

---

## Phase 5: Enterprise Governance, Billing & Developer Platform

### Sprint 13: Subscription Billing, Metering & Quotas (Stripe Integration)
*Turn the API into a revenue-generating commercial B2B platform with seat-based billing.*

- [ ] **13.1 Database Migration (Subscriptions & Quotas):**
  - Table: `tenant_subscriptions`:
    - `tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE`
    - `stripe_customer_id VARCHAR(100) NOT NULL UNIQUE`
    - `stripe_subscription_id VARCHAR(100) UNIQUE`
    - `plan_tier VARCHAR(20) NOT NULL DEFAULT 'FREE' CHECK (plan_tier IN ('FREE', 'PRO', 'ENTERPRISE'))`
    - `status VARCHAR(30) NOT NULL DEFAULT 'ACTIVE'`
    - `current_period_end TIMESTAMPTZ`
    - `seat_count INT NOT NULL DEFAULT 5`
- [ ] **13.2 Stripe Customer & Checkout Session Flow:**
  - `POST /api/v1/billing/checkout` (Generates Stripe Checkout session for upgrading to Pro/Enterprise).
  - `POST /api/v1/billing/portal` (Generates Stripe Customer Portal session for updating cards/invoices).
- [ ] **13.3 Stripe Webhook Processing (BullMQ Isolated Queue):**
  - Endpoint: `POST /api/v1/billing/webhook` (Verifies Stripe HMAC signature via `stripe.webhooks.constructEvent`).
  - Enqueues event into BullMQ `billing` queue.
  - Handles: `checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.payment_failed`.
- [ ] **13.4 Quota & Feature Gating Middleware (`src/middleware/quota.ts`):**
  - Blocks adding members if tenant exceeds subscribed `seat_count`.
  - Restricts Webhook endpoints and Audit Log verification to `PRO` and `ENTERPRISE` tiers.
- [ ] **13.5 Automated Integration Tests:**
  - Test webhook signature validation and seat quota enforcement.

---

### Sprint 14: Data Export, Retention & GDPR Compliance
*Guarantees enterprise data portability, legal hold, and privacy compliance.*

- [x] **14.1 Workspace Bulk Data Export Engine:**
  - `POST /api/v1/tenants/:id/export` (`requireRole('OWNER')`) streaming gzip-compressed NDJSON (`projects`, `tasks`, `audit_logs`) in constant-memory `500`-row keyset batches (`src/modules/tenants/tenant.controller.ts`).
- [x] **14.2 Soft-Delete & Recycle Bin Retention:**
  - Applied Migration `020_sprint14-soft-delete-and-gdpr` adding `deleted_at` and partial trash indexes to `users`, `projects`, and `tasks`; updated `ProjectRepository` and `TaskRepository` to soft-delete (recursively for task hierarchies) and filter `deleted_at IS NULL`; mounted `GET /api/v1/trash` and `POST /api/v1/trash/:id/restore` (`30`-day window + `409 PARENT_PROJECT_DELETED` guard) in `src/modules/trash/trash.routes.ts`.
- [x] **14.3 GDPR Right to Erasure (User Anonymization):**
  - `POST /api/v1/users/me/anonymize` (`UserService.anonymizeAccount`) enforcing sole-`OWNER` guard (`409 SOLE_OWNER_CANNOT_ANONYMIZE`), scrubbing PII in-place (`deleted-<id>@anonymized.local`, `[Deleted User]`), purging sessions/PATs/MFA/identities/memberships, setting Redis `denylist:user_before`, and preserving `audit_logs` hash chains (`auditService.verifyChain` valid).
  - Verified in `tests/integration/sprint14-export-trash-gdpr.test.ts` (3/3 passing, 2026-12-05).

---

### Sprint 15: Public Developer API & Automated OpenAPI 3.1 Documentation
*Exposes a world-class public API platform for external integrations and developer ecosystems.*

- [x] **15.1 Fine-Grained Scopes Expansion for PATs:**
  - Expanded `VALID_PAT_SCOPES` and `hasRequiredScope` (`src/lib/pat.ts`) with `issues:read`, `issues:write`, `members:read`, `members:write`, and `webhooks:admin` (implying `webhooks:write` & `webhooks:read`).
- [x] **15.2 Tiered Rate Limiting:**
  - Applied Migration `021_sprint15-tenant-plan-tiers` adding `tenants.plan` (`FREE`, `PRO`, `ENTERPRISE`).
  - Cached `plan` in `requireTenant` (`src/middleware/tenant.ts`), added dynamic `limit` support + `PLAN_RATE_LIMITS` (`FREE: 60/min`, `PRO: 600/min`, `ENTERPRISE: 3000/min`) + `tieredRateLimiter` (`src/middleware/rate-limiter.ts`).
- [x] **15.3 OpenAPI 3.1 Specification & Swagger UI:**
  - Built Zod-driven OpenAPI 3.1 generator (`src/docs/openapi.ts`) using `@asteasolutions/zod-to-openapi` (`OpenApiGeneratorV31`) and mounted `GET /openapi.json` + Swagger UI at `GET /docs` in `src/app.ts`.
  - Verified in `tests/integration/sprint15-public-api-openapi.test.ts` (3/3 passing, 2026-12-05).

---

## Execution Order Dependency Graph

```
Sprint 1: Identity & Sessions ──────► Sprint 2: 2FA / MFA (TOTP, Phone, Backup)
                │                                       │
                ▼                                       ▼
Sprint 3: Workspace & Invites ──────► Sprint 4: Two-Tier Authorization (Projects)
                │                                       │
                ▼                                       ▼
Sprint 5: Issues, Hierarchy & Epics ─► Sprint 6: Blockers (DAG) & Custom Fields
                │                                       │
                ▼                                       ▼
Sprint 7: Sprints & Burndown ───────► Sprint 8: Worklogs & Time Tracking
                │                                       │
                ▼                                       ▼
Sprint 9: Activity & Mentions ──────► Sprint 10: S3/R2 Attachments
                │                                       │
                ▼                                       ▼
Sprint 11: In-App Notifications ────► Sprint 12: Real-Time SSE Gateway
                │                                       │
                ▼                                       ▼
Sprint 13: Stripe Subscriptions ────► Sprint 14: Data Export & GDPR
                                                        │
                                                        ▼
                                      Sprint 15: Public API & OpenAPI 3.1
```

---

## Verification & Definition of Done for Every Sprint

1. **Strict TypeScript:** Clean compile with zero errors (`npm run build`).
2. **ESLint 9 Flat Config:** Zero warnings, zero `any` types, zero `console.log` statements (`npm run lint`).
3. **Adversarial Integration Tests:** Every single endpoint covered by automated tests verifying happy paths, edge cases, permission violations (403), and token expiration (`npm test`).
4. **Zero ORMs:** All queries written in raw SQL with parameterization (`$1, $2`).
5. **Observability:** Custom Prometheus metrics and OpenTelemetry trace spans registered for each major subsystem.

---

## Deployment & Container Hosting Strategy (Monorepo → GHCR)

When Project #1 is complete and ready to host, **do not split the monorepo**:
1. **Publish from CI:** Add `docker/login-action` + `docker push` to `.github/workflows/01-saas-api-ci.yml` (authenticated with `GITHUB_TOKEN`) to publish `ghcr.io/sudhakar-pj/01-saas-api:latest` (and commit-SHA tags) whenever `main` passes CI.
2. **Pull & Run Anywhere:** Deploy that pre-built container image on Railway, Render, Fly.io, AWS ECS, Coolify, or a VPS (`docker compose pull && docker compose up -d`).
3. **Single Image, Three Roles:** Use the exact same image for the one-shot `migrate` job (`npm run migrate:up`), the API `app` (`node dist/index.js`), and the BullMQ `worker` (`node dist/jobs/worker.js`).

---

## Post-Sprints Production Readiness Checklist (Before Live Hosting)

- [ ] **P.1 Real Email Provider & HTML/Text Templates (`src/services/email.service.ts`):**
  - Write HTML + plain-text email templates for `welcome-email`, `email-verification`, `password-reset`, `task-assigned`, and `workspace-invitation`.
  - Implement a real `IEmailService` adapter (e.g., Resend, AWS SES, or Nodemailer SMTP) toggled via `EMAIL_PROVIDER=mock|resend|smtp` in `env.ts` (keep `MockEmailService` for automated tests).
- [ ] **P.2 Workspace Invitation Email Delivery (`src/modules/tenants/tenant.service.ts`):**
  - Dispatch `workspace-invitation` emails through the transactional outbox on `createInvitation`, and omit raw `inviteToken` from production API responses once live email delivery is enabled.
- [ ] **P.3 Live Secrets & OIDC Credentials:**
  - Provision production `ENCRYPTION_MASTER_KEY` (64 hex chars), rotate `app_runtime` DB password (`ALTER ROLE app_runtime WITH PASSWORD '...'`), and configure live `OIDC_GOOGLE_*` / `OIDC_MICROSOFT_*` credentials if SSO is enabled.
