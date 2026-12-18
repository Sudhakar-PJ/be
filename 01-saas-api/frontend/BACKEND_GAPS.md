# Backend gaps

Problems in the backend (`../backend`) found while building the frontend, grouped by how much
they matter. Each says which module found it, what's wrong, what the frontend does about it
for now, and a suggested fix. PJ wants them plugged when there's a chance and picks when;
the assistant gives snippets (with a test) and doesn't change backend code. Suggested order
and the after-fix steps: "Backend holes" in `NEXT_SESSION.md`.

Add new gaps here at the end of each module (and mention them in the module's hand-off).
Delete an entry once the backend fixes it, and undo the frontend workaround it names.

Contents: [Security](#security-and-data-exposure) · [Wrong behaviour](#wrong-behaviour) ·
[Missing features](#missing-features) · [Request count](#request-count-and-the-rate-limit) ·
[Error codes and API contract](#error-codes-and-the-api-contract)

---

## Security and data exposure

- **Idempotent creates cache secrets in Redis for 24 hours** (M13). `idempotency()` stores the
  whole 2xx response, so `POST /pats` with an Idempotency-Key keeps the raw token, and
  `POST /webhooks` the signing secret, in Redis in plain text for a day, and a replay hands
  them out again. *Frontend:* sends no key on these two creates and disables the button while
  the request runs. *Fix:* don't cache bodies for these routes (or cache them without the
  secret and answer a replay with 409).
- **The workspace summary counts private projects** (M7). `GET /tenants/{id}` counts
  `projects` outside the user's RLS context, so the overview's project count includes private
  projects the viewer can't open, and reveals that they exist. *Fix:* count inside the user's
  RLS context.
- **The invitation list sends `token_hash`** (M11), in snake_case rows. Admins never need the
  hash. *Frontend:* the response schema drops it. *Fix:* batch 3 of
  `BACKEND_RESPONSE_SCHEMAS.md` (map the rows, leave the hash out).

## Wrong behaviour

- **An expired invitation blocks a new one for 30 days** (M11). Nothing marks invitations
  EXPIRED, so an expired one stays PENDING; the unique index on pending `(tenant_id, email)`
  then refuses a new invitation (`409 RESOURCE_CONFLICT`) until the retention job deletes it
  30 days after expiry, and the list (which hides expired ones) gives admins no way to
  withdraw it. *Fix:* mark that address's expired invitations EXPIRED before inserting.
- **Custom field keys can clash across scopes** (M12). The unique indexes cover
  `(tenant, key)` for workspace-wide fields and `(tenant, project, key)` for a project's, so a
  workspace-wide `env` and a project's `env` can both exist, and on that project's tasks they
  read and write one value. *Frontend:* the settings form refuses it. *Fix:* check the other
  scope before inserting.
- **Archived projects still accept tasks** (M8). `POST /tasks` doesn't check the project's
  status. *Frontend:* no New task in an archived project. *Fix:* refuse with a specific code.
- **Inviting an existing member is accepted** (M11). *Frontend:* checks the member list
  first. *Fix:* refuse with a specific code.
- **No Idempotency-Key on `POST /tenants`** (M5). A retried create after a lost response makes
  a second workspace. *Frontend:* only prevents double submits.

## Missing features

- **Task list has no sort** (M8). `GET /tasks` always orders by `created_at DESC` (the keyset
  cursor is built on it), so the list can't sort by priority, due date or status. Sorting the
  loaded pages in the browser would be wrong once there's a second page, so the list is
  newest-first only. *Fix:* a `sort` parameter with a cursor per sort key.
- **No order within a board column** (M10). Tasks have no position or rank, so a card dropped
  in a column lands where its creation date puts it, and cards can't be reordered by hand.
  *Fix:* a `position` (or rank) column and a way to set it.
- **Task filters take one value each** (M8). `status`, `priority` and `issueType` accept a
  single value, so "all open tasks" (everything but Done and Canceled) isn't one query.
  *Frontend:* the filters are single-choice.
- **No total count on task lists** (M8). `pageInfo` has no total, so the list says "300 tasks
  so far" while pages are still to come, not "300 of 2,140".
- **Only owners can remove members, and nobody else can leave** (M11).
  `DELETE /tenants/{id}/members/{userId}` is OWNER-only, so admins, members and viewers can't
  leave a workspace themselves. *Fix:* let anyone remove themselves.
- **No resend for an invitation** (M11). *Frontend:* withdraw and invite again.
- **Custom fields can't be edited** (M12). No PATCH, so fixing a typo or adding a dropdown
  option means delete and create again. Deleting leaves values in tasks'
  `custom_field_values` (harmless: the task form sends only changed keys).
- **Security policies can't be changed through the API** (M12). `enforce_2fa` and
  `sso_required` are read-only (`PATCH /tenants/:id` takes only name and slug), and
  `allowed_sso_domains` isn't in any response, so settings can't show the allowed domains.
  *Frontend:* M12 shows the policies read-only.
- **Project list can't filter by status** (M7). `GET /projects` has only `cursor` and
  `limit`, so archived projects are listed with active ones (marked and muted).
- **Projects list has no search** (M12). *Frontend:* the project picker in "New field" lists
  the first 50 projects.
- **No audit-log endpoint for workspace admins.** The audit module has no routes; only the
  user's own security events are readable (`GET /users/me/security-events`).
- **Members have no page for their own tokens** (M13). Any member can create a token, but the
  token pages are in admin settings. Partly a frontend decision for PJ: an "Access tokens"
  tab open to members (their own tokens only), or part of M15.
- **SSO callback returns JSON to the API URL** (integration notes §7). SSO sign-in waits on it.

## Request count and the rate limit

- **FREE plan rate limit is tight for the app** (M9). `PLAN_RATE_LIMITS.FREE` is 60 requests a
  minute per user. Opening one task fetches the task, subtasks, links, activity and each
  linked task (5–8 requests), so triaging a dozen tasks a minute, or a few reloads, hits 429.
  *Frontend:* sections show "too many requests" with a retry. *Fix:* a higher FREE budget for
  reads, or the two items below.
- **Relations carry only task IDs** (M9). `GET /tasks/{id}/relations` returns IDs, so the UI
  fetches each linked task to show its number and title (one request per link). *Fix:* embed
  `{number, title, projectId, status}` of the other task.
- **The board costs six list requests** (M10), one per status, since the list takes one
  status at a time. *Fix:* a board endpoint (first page of every status in one response).

## Error codes and the API contract

- **Generic error codes where the frontend needs to know what failed.** *Frontend:* maps them
  by context, which is right only while each route has one cause.
  - Duplicate workspace slug (M5): `409 RESOURCE_CONFLICT` (Postgres 23505).
  - Duplicate pending invitation (M11): `409 RESOURCE_CONFLICT`.
    *Fix:* `INVITATION_ALREADY_PENDING`.
  - Duplicate custom field key (M12): `409 RESOURCE_CONFLICT`.
  - Webhook URL that isn't public (M13): `400 BAD_REQUEST`, told apart only by its text.
    *Fix:* `WEBHOOK_URL_NOT_PUBLIC`.
- **No success response body is documented** (M2). In `src/docs/openapi.ts` the `op()` helper
  emits `success` as a description only, so the 2xx responses in `/openapi.json` have no
  content schema and the generated client types every response body as undefined.
  *Frontend:* checks each response with hand-written zod schemas in
  `src/lib/api/responses.ts`.
- **Responses that are still database rows** (snake_case): `GET /tenants`, the member lists
  (`GET /tenants/{id}/members`, `GET /projects/{id}/members`) and the invitation list.
  *Fix:* the batches in `BACKEND_RESPONSE_SCHEMAS.md`; the frontend accepts both shapes, so
  each batch needs no frontend change.
- **The idempotent-replay header isn't exposed** (M2). `X-Cache-Lookup: HIT-IDEMPOTENT` is not
  in the CORS exposed headers, so the browser can't tell a replay from a fresh 2xx.
  *Frontend:* treats both as success. *Fix:* add it to `exposedHeaders`.
- **Readiness body is undocumented** (M0). `GET /ready` and `/health/ready` return the
  `checkReadiness()` result with 200 or 503, but the OpenAPI spec declares no schema, and the
  503 body isn't RFC 9457 problem details. *Frontend:* the status widget shows only ready or
  not ready.

---

**Not a gap, but easy to trip on:** `PATCH /tasks/{id}` *merges* `customFieldValues` into the
stored object (`custom_field_values || $new`). Send only changed keys, `null` to clear one.
