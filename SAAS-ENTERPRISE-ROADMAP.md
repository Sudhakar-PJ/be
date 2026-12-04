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

- [ ] **N.1** OIDC Authorization Code flow with PKCE as a **client** (Google / Microsoft): `state` + `nonce` validation, ID token verification via provider JWKS, account linking by verified email.
- [ ] **N.2** Table `user_identities (user_id, provider, provider_subject, UNIQUE(provider, provider_subject))`.
- [ ] **N.3** Tenant-level SSO enforcement (`tenants.sso_required`, allowed email domains).
- [ ] **N.4** Study only (no build): SAML 2.0 vs OIDC, SCIM user provisioning.
- [ ] **N.5** Adversarial tests: CSRF via missing `state`, ID token replay via `nonce`, account takeover via unverified email linking.

---

## Phase 1: Identity, Multi-Factor Authentication (MFA/2FA) & Security

### Sprint 1: Identity Lifecycle, Password Reset & Session Tracking
*Ensures secure user onboarding, self-service recovery, and visibility over active devices.*

- [ ] **1.1 Database Migration (Identity & Sessions):**
  - Add to `users`: `verification_token_hash VARCHAR(64)`, `verification_token_expires_at TIMESTAMPTZ`, `timezone VARCHAR(50) DEFAULT 'UTC'`, `locale VARCHAR(10) DEFAULT 'en'`, `avatar_url VARCHAR(500)`.
  - Add to `sessions`: `user_agent TEXT`, `ip_address VARCHAR(45)`, `device_name VARCHAR(100)`, `last_active_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP`.
  - Table: `password_resets (id UUID PK, user_id UUID REFERENCES users, token_hash VARCHAR(64) UNIQUE, expires_at TIMESTAMPTZ, used_at TIMESTAMPTZ, created_at TIMESTAMPTZ)`.
- [ ] **1.2 Email Verification Loop:**
  - `POST /api/v1/auth/resend-verification` (Rate-limited, generates CSPRNG token, enqueues BullMQ email).
  - `POST /api/v1/auth/verify-email` (Validates token hash, marks `is_verified = true`, invalidates token).
- [ ] **1.3 Self-Service Password Reset ("Forgot Password"):**
  - `POST /api/v1/auth/forgot-password` (Public, timing-safe lookup, generates 1-hour expiration token, enqueues BullMQ email).
  - `POST /api/v1/auth/reset-password` (Validates token, Argon2id re-hashes new password, marks token used, atomically revokes all existing refresh tokens in `sessions` and denylists active JWTs).
- [ ] **1.4 User Profile & Settings:**
  - `GET /api/v1/users/me` (Profile details, global metadata).
  - `PATCH /api/v1/users/me` (Update name, avatar URL, time zone, locale).
  - `POST /api/v1/users/me/change-password` (Verifies current password via Argon2id before updating).
- [ ] **1.5 Active Session & Device Manager:**
  - `GET /api/v1/users/me/sessions` (Lists active logged-in devices with IP, browser, OS, and last active timestamp).
  - `DELETE /api/v1/users/me/sessions/:id` (Revokes a specific remote session).
  - `DELETE /api/v1/users/me/sessions/other` (Revokes all active sessions except the current device).
- [ ] **1.6 Automated Integration Tests:**
  - Test verification token expiration and replay attacks.
  - Test password reset cascade and immediate revocation of old sessions.

---

### Sprint 2: Multi-Factor Authentication Engine (TOTP, SMS/WhatsApp & Backup Codes)
*Provides enterprise-grade multi-factor security compliant with SOC2/ISO27001 requirements.*

- [ ] **2.1 Database Migration (MFA Credentials):**
  - Table: `user_mfa_settings`:
    - `user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE`
    - `totp_enabled BOOLEAN NOT NULL DEFAULT FALSE`
    - `totp_secret_encrypted TEXT` (Encrypted at rest using AES-256-GCM with application secret key)
    - `sms_enabled BOOLEAN NOT NULL DEFAULT FALSE`
    - `phone_number VARCHAR(20)`
    - `whatsapp_enabled BOOLEAN NOT NULL DEFAULT FALSE`
    - `created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP`, `updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP`
  - Table: `user_backup_codes`:
    - `id UUID PRIMARY KEY`, `user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`
    - `code_hash VARCHAR(64) NOT NULL` (SHA-256 hashed single-use codes)
    - `used_at TIMESTAMPTZ`, `created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP`
- [ ] **2.2 Authenticator App (TOTP - RFC 6238):**
  - Compatible with Google Authenticator, Microsoft Authenticator, 1Password, and Authy.
  - `POST /api/v1/auth/mfa/totp/setup` (Generates base32 secret, returns `otpauth://totp/SaaS:{email}?secret=...` URI and QR code data URI).
  - `POST /api/v1/auth/mfa/totp/enable` (Verifies 6-digit TOTP code with time drift window ±30s, encrypts secret in DB, activates TOTP).
  - `POST /api/v1/auth/mfa/totp/disable` (Requires password re-entry + valid TOTP code to disable).
- [ ] **2.3 Phone OTP (SMS & WhatsApp Delivery):**
  - Provider abstraction interface (`SmsProvider`, `WhatsAppProvider`).
  - `POST /api/v1/auth/mfa/phone/send-otp` (Generates 6-digit cryptographically secure numeric OTP, hashes and stores in Redis with 5-minute TTL, rate-limited to 1 per 60s).
  - `POST /api/v1/auth/mfa/phone/verify` (Validates OTP from Redis, marks phone verified).
- [ ] **2.4 Emergency Backup Recovery Codes:**
  - `POST /api/v1/auth/mfa/backup-codes/generate` (Generates 10 single-use formatted codes `xxxx-xxxx-xxxx`, stores SHA-256 hashes, displays plain codes to user once).
- [ ] **2.5 Two-Step Authentication Cascade in Login:**
  - Update `POST /api/v1/auth/login`:
    - If user has 2FA enabled, password verification does **not** issue full tokens.
    - Instead, returns `200 OK` with `{ "mfaRequired": true, "mfaToken": "..." }` (Short-lived 5-minute temporary token signed with RS256).
  - `POST /api/v1/auth/mfa/verify`:
    - Accepts `mfaToken` + (`totpCode` OR `phoneOtp` OR `backupCode`).
    - Upon verification, issues genuine access token + HttpOnly refresh cookie.
- [ ] **2.6 Organization-Level 2FA Enforcement Policy:**
  - Add `enforce_2fa BOOLEAN DEFAULT FALSE` to `tenants` table.
  - Middleware guard: If tenant enforces 2FA and member has not enabled 2FA, blocks access to tenant routes with `403 Forbidden` (`MFA_SETUP_REQUIRED`).
- [ ] **2.7 Automated Integration Tests:**
  - Test TOTP verification against RFC 6238 test vectors and drift tolerance.
  - Test backup code single-use invalidation.
  - Test login two-step cascade and 2FA tenant enforcement.

---

## Phase 2: Organization Workspaces, Teams & Two-Tier Authorization

### Sprint 3: Organization Workspaces & Cryptographic Team Invites
*Transitions from test-seeded multi-tenancy to self-service organization lifecycle.*

- [ ] **3.1 Database Migration (Workspace Invitations & Lifecycle):**
  - Table: `tenant_invitations`:
    - `id UUID PRIMARY KEY`, `tenant_id UUID REFERENCES tenants ON DELETE CASCADE`
    - `email VARCHAR(255) NOT NULL`, `role VARCHAR(20) NOT NULL CHECK (role IN ('ADMIN', 'MEMBER', 'VIEWER'))`
    - `token_hash VARCHAR(64) NOT NULL UNIQUE`, `invited_by UUID REFERENCES users`
    - `status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACCEPTED', 'EXPIRED', 'REVOKED'))`
    - `expires_at TIMESTAMPTZ NOT NULL`, `created_at`, `updated_at`
  - Unique partial index: `(tenant_id, LOWER(email)) WHERE status = 'PENDING'`.
  - Add to `tenants`: `avatar_url VARCHAR(500)`, `deleted_at TIMESTAMPTZ` (Soft deletion support).
- [ ] **3.2 Workspace Provisioning & Directory API:**
  - `POST /api/v1/tenants` (Creates workspace, automatically inserts caller into `tenant_members` as `OWNER`).
  - `GET /api/v1/tenants` (Lists all workspaces the authenticated user belongs to with role badges).
  - `GET /api/v1/tenants/:id` (Returns tenant metadata, member counts, project counts).
  - `PATCH /api/v1/tenants/:id` (Update name, slug, logo; restricted to `OWNER` / `ADMIN`).
- [ ] **3.3 Cryptographic Team Invitations Engine:**
  - `POST /api/v1/tenants/:id/invitations` (`requireRole('ADMIN')`, creates CSPRNG token, stores SHA-256 hash, enqueues BullMQ invite email).
  - `GET /api/v1/tenants/:id/invitations` (`requireRole('ADMIN')`, lists active pending invitations).
  - `DELETE /api/v1/tenants/:id/invitations/:inviteId` (`requireRole('ADMIN')`, revokes invitation).
  - `GET /api/v1/invitations/:token` (Public preview endpoint: returns workspace name, role, inviter name).
  - `POST /api/v1/invitations/:token/accept` (`authenticate`, atomic transaction: verifies user email matches, sets status `ACCEPTED`, inserts into `tenant_members`).
- [ ] **3.4 Role Management & Anti-Escalation Safeguards:**
  - `GET /api/v1/tenants/:id/members` (Lists team members with joined dates and roles).
  - `PATCH /api/v1/tenants/:id/members/:userId` (`requireRole('OWNER')`, promotes/demotes role).
  - Invariant Guard: Prevent demoting the last `OWNER` (prevents orphaned tenants).
  - `DELETE /api/v1/tenants/:id/members/:userId` (`requireRole('OWNER')`, removes user from workspace, cascading to all projects).
  - `POST /api/v1/tenants/:id/transfer-ownership` (Transfers `OWNER` role to another admin atomically).
- [ ] **3.5 Automated Integration Tests:**
  - Test invitation token expiration, cross-account acceptance blocking, and anti-orphaning role checks.

---

### Sprint 4: Two-Tier Authorization & Project-Level Memberships
*Compartmentalizes projects so users only see and query projects they are explicitly assigned to.*

- [ ] **4.1 Database Migration (Project Memberships & Scoped RLS):**
  - Table: `project_members`:
    - `project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE`
    - `user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`
    - `role VARCHAR(20) NOT NULL DEFAULT 'CONTRIBUTOR' CHECK (role IN ('LEAD', 'CONTRIBUTOR', 'VIEWER'))`
    - `created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP`
    - `PRIMARY KEY (project_id, user_id)`
  - Update `projects` table: add `lead_id UUID REFERENCES users(id)`, `status VARCHAR(20) DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ARCHIVED'))`.
  - Update PostgreSQL RLS Policy on `projects`:
    - Accessible if user has `tenant_role IN ('OWNER', 'ADMIN')` **OR** exists in `project_members`.
  - Update PostgreSQL RLS Policy on `tasks`:
    - Scoped via project membership (if user can't see the project, they cannot query its tasks).
- [ ] **4.2 Project Membership Management Endpoints:**
  - `POST /api/v1/projects/:id/members` (Assigns user from `tenant_members` to the project).
  - `DELETE /api/v1/projects/:id/members/:userId` (Removes member from project).
  - `GET /api/v1/projects/:id/members` (Lists all users assigned to the project).
- [ ] **4.3 Project Lifecycle & Archival:**
  - `PATCH /api/v1/projects/:id` (Update description, lead, key).
  - `POST /api/v1/projects/:id/archive` & `POST /api/v1/projects/:id/unarchive` (Read-only project freeze).
- [ ] **4.4 Automated Integration Tests:**
  - Adversarial test: Verify a `MEMBER` assigned to Project Alpha receives `404`/`403` when trying to query Project Beta or its tasks.

---

## Phase 3: The Jira / Linear Issue Tracking Engine

### Sprint 5: Issue Hierarchy (Epics & Subtasks), Assignees & Scheduling
*Upgrades simple tasks into Jira/Linear-grade issues with parent-child rollups and ownership.*

- [ ] **5.1 Database Migration (Issue Hierarchy & Ownership):**
  - Update `tasks` table:
    - `assignee_id UUID REFERENCES users(id) ON DELETE SET NULL`
    - `reporter_id UUID NOT NULL REFERENCES users(id)`
    - `issue_type VARCHAR(20) NOT NULL DEFAULT 'TASK' CHECK (issue_type IN ('EPIC', 'TASK', 'BUG', 'SUBTASK'))`
    - `parent_task_id UUID REFERENCES tasks(id) ON DELETE CASCADE`
    - `due_date TIMESTAMPTZ`, `start_date TIMESTAMPTZ`
    - `estimated_hours NUMERIC(6,2)`, `logged_hours NUMERIC(6,2) DEFAULT 0`
  - Indexes: `idx_tasks_assignee (tenant_id, assignee_id)`, `idx_tasks_parent (parent_task_id)`.
- [ ] **5.2 Issue Hierarchy & Subtask APIs:**
  - `GET /api/v1/tasks/:id/subtasks` (Lists child tasks under a parent Epic or Task).
  - Automatic progress calculation (calculates percentage of subtasks marked `DONE`).
- [ ] **5.3 Task Scheduling & Workflows:**
  - Workflow Statuses: `BACKLOG`, `TODO`, `IN_PROGRESS`, `IN_REVIEW`, `DONE`, `CANCELLED`.
  - State machine transition rules (e.g. subtasks must be closed or confirmed before closing parent task).
- [ ] **5.4 Multi-Dimensional Query Filtering:**
  - Filter combinations:
    - `?assignee=me|unassigned|<uuid>`
    - `?reporter=<uuid>`
    - `?issueType=BUG|TASK|EPIC`
    - `?dueBefore=...&dueAfter=...`
    - `?priority=URGENT|HIGH|MEDIUM|LOW`
- [ ] **5.5 Automated Integration Tests:**
  - Test assignee assignment, subtask cascade deletion, and hierarchical rollup.

---

### Sprint 6: Issue Dependencies, Blockers & Custom Fields Engine
*Prevents circular project blockers and provides customizable metadata schemas per organization.*

- [ ] **6.1 Database Migration (Dependencies & Custom Fields):**
  - Table: `task_relations`:
    - `id UUID PRIMARY KEY`, `tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE`
    - `source_task_id UUID REFERENCES tasks(id) ON DELETE CASCADE`
    - `target_task_id UUID REFERENCES tasks(id) ON DELETE CASCADE`
    - `relation_type VARCHAR(20) NOT NULL CHECK (relation_type IN ('BLOCKS', 'BLOCKED_BY', 'RELATES_TO', 'DUPLICATES'))`
    - `UNIQUE (source_task_id, target_task_id, relation_type)`
  - Table: `custom_field_definitions`:
    - `id UUID PRIMARY KEY`, `tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE`
    - `project_id UUID REFERENCES projects(id) ON DELETE CASCADE` (Null = tenant-wide)
    - `name VARCHAR(50) NOT NULL`, `field_type VARCHAR(20) NOT NULL CHECK (field_type IN ('TEXT', 'NUMBER', 'DROPDOWN', 'DATE', 'MULTI_SELECT'))`
    - `options_json JSONB`, `created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP`
  - Add to `tasks`: `custom_field_values JSONB DEFAULT '{}'::jsonb`.
  - GIN Index: `CREATE INDEX idx_tasks_custom_fields ON tasks USING gin (custom_field_values)`.
- [ ] **6.2 Directed Acyclic Graph (DAG) Blocker Cycle Detection:**
  - `POST /api/v1/tasks/:id/relations` (Creates relation; runs DFS cycle detection in raw SQL / memory to block circular loops like "A blocks B blocks A").
  - `DELETE /api/v1/tasks/:id/relations/:relationId`.
- [ ] **6.3 Custom Fields Definition & Storage APIs:**
  - `POST /api/v1/custom-fields` (Defines custom field schema).
  - Validation middleware: Validates `custom_field_values` against definitions on task creation/update.
- [ ] **6.4 Automated Integration Tests:**
  - Test cycle prevention (returns `400 Bad Request: CIRCULAR_DEPENDENCY_DETECTED`).
  - Test GIN-indexed JSONB querying on custom fields.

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

- [ ] **9.1 Database Migration (Activity Feed):**
  - Table: `task_activities`:
    - `id UUID PRIMARY KEY`, `tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE`
    - `task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE`
    - `actor_id UUID NOT NULL REFERENCES users(id)`
    - `action VARCHAR(50) NOT NULL` (e.g., `STATUS_CHANGED`, `ASSIGNEE_UPDATED`, `COMMENT_ADDED`)
    - `field_name VARCHAR(50)`, `old_value TEXT`, `new_value TEXT`
    - `created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP`
  - Index: `idx_task_activities_task ON task_activities(task_id, created_at DESC)`.
- [ ] **9.2 Automated Change Interceptor / Audit Service:**
  - Automatically captures field diffs on every `PATCH /api/v1/tasks/:id` (e.g. status changed from `TODO` to `DONE`, assignee changed from `Alice` to `Bob`).
  - `GET /api/v1/tasks/:id/activity` (Returns paginated chronological timeline).
- [ ] **9.3 Mentions Parsing Engine:**
  - Parser utility that scans task descriptions and comments for `@username` patterns.
  - Automatically identifies mentioned users and triggers in-app and email notifications.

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

- [ ] **14.1 Workspace Bulk Data Export Engine:**
  - `POST /api/v1/tenants/:id/export` (`requireRole('OWNER')`, enqueues BullMQ export job).
  - Worker queries all projects, tasks, comments, labels, and audit logs, streams into a structured JSON/CSV bundle, compresses into an AES-encrypted ZIP file, uploads to S3, and emails a secure 24-hour download link.
- [ ] **14.2 Soft-Delete & Recycle Bin Retention:**
  - Soft delete on projects and tasks (`deleted_at TIMESTAMPTZ`).
  - `GET /api/v1/trash` & `POST /api/v1/trash/:id/restore` (30-day restore window before automated background hard-delete).
- [ ] **14.3 GDPR Right to Erasure (User Anonymization):**
  - `POST /api/v1/users/me/anonymize` (Scrubs email, full name, phone number; replaces comment authors with `[Deleted User]`).

---

### Sprint 15: Public Developer API & Automated OpenAPI 3.1 Documentation
*Exposes a world-class public API platform for external integrations and developer ecosystems.*

- [ ] **15.1 Fine-Grained Scopes Expansion for PATs:**
  - Expand `pat.ts` with granular scopes:
    - `issues:read`, `issues:write`
    - `projects:read`, `projects:write`
    - `members:read`, `members:write`
    - `webhooks:admin`
- [ ] **15.2 Tiered Rate Limiting:**
  - Sliding-window Redis Lua limiter configured per subscription plan:
    - `FREE`: 60 requests/minute
    - `PRO`: 600 requests/minute
    - `ENTERPRISE`: 3,000 requests/minute
- [ ] **15.3 OpenAPI 3.1 Specification & Swagger UI:**
  - Automated contract generation from Zod schemas.
  - Mount `/docs` (Swagger UI) and `/openapi.json` endpoint.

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
