# Backend gaps

Problems in the backend (`../backend`) found while building the frontend, grouped by how much
they matter. Each says which module found it, what's wrong, what the frontend does about it
for now, and a suggested fix. They are phase 2 of PJ's order (rule 1 in `NEXT_SESSION.md`):
after the customer frontend is finished, the assistant writes the fixes itself, one at a
time with a test, for PJ to review. Suggested order and the after-fix steps: "Backend holes"
in `NEXT_SESSION.md`.

Add new gaps here at the end of each module (and mention them in the module's hand-off).
Delete an entry once the backend fixes it, and undo the frontend workaround it names.

Contents: [Security](#security-and-data-exposure) · [Wrong behaviour](#wrong-behaviour) ·
[Missing features](#missing-features) · [Request count](#request-count-and-the-rate-limit) ·
[Error codes and API contract](#error-codes-and-the-api-contract)

---

## Security and data exposure

- **"Sign out other sessions" signs out this one too** (M15). The refresh cookie has
  `path: "/api/v1/auth"`, so `DELETE /users/me/sessions/other` never receives it; with no
  current token, `revokeOtherForUser` revokes every session. `GET /users/me/sessions` also
  doesn't mark the current one. *Frontend:* no sessions page yet. *Fix 2:* a session id
  claim in the access token; mark `current` in the list and keep it in "revoke others".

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
- **The `members:read` and `members:write` token scopes do nothing** (M13, found adding the
  members' tokens tab). `VALID_PAT_SCOPES` accepts them, but every `/tenants/*` route
  (members, invitations) runs `requireUserSession`, which refuses tokens, and no route calls
  `requireScope("members:…")`. A token with them can't reach anything they name. *Frontend:*
  the New token form no longer offers a Members area (existing tokens still describe it).
  *Fix:* either let tokens read members (`GET /tenants/{id}/members` without
  `requireUserSession`, behind `requireScope("members:read")`) or drop the two scopes from
  `VALID_PAT_SCOPES`.
- **A viewer can't revoke their own token** (M13). `DELETE /pats/{id}` needs MEMBER, so
  someone lowered to VIEWER keeps their old tokens (now read-only, since a token acts with
  its maker's current role) and can't revoke them; only an admin can. *Frontend:* viewers
  don't get the tokens tab. *Fix:* let the token's owner revoke it whatever their role (the
  service already checks owner-or-admin).

- **A project whose key was reused can't be restored** (M14). Restore answers `409
  PROJECT_KEY_ALREADY_EXISTS` "Rename it before restoring", but `PATCH /projects/{id}` can't
  change a key, so the only way back is deleting the other project. *Frontend:* says so in
  the refusal. *Fix:* let restore take a new key (`POST /trash/{id}/restore` with
  `{ key }`), or allow changing a project's key.

## Missing features

- **`GET /users/me` doesn't say whether MFA is on or a password exists** (M15). *Frontend:*
  no MFA page yet; the profile schema accepts `mfaEnabled` and `hasPassword` as optional.
  *Fix 1:* add both to the profile response. Written out in full in "Ready to type: fix 1"
  at the end of this file. Not applied yet (phase 2).
- **Changing the password signs out this session too** (M15). It revokes every session and
  JWT and answers "Please log in again". *Frontend:* signs out and shows "Password changed"
  on sign-in. *Fix 3:* revoke the others, then issue this browser a new session.
- **The email can't be changed** (M15): no endpoint. *Frontend:* shows it read-only.

- **No workspace policy for member tokens** (M13). Any MEMBER can create tokens, and owners
  can't turn that off. Low priority: a token can never do more than its maker. *Fix:* a
  security-policy flag (say `members_can_create_tokens`, default on) checked in `POST /pats`.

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

- **Trash items say too little** (M14). A task item has no key (`WEB-12`), no parent task
  id, and only a project id, so the trash can't show the key, can't point a subtask at its
  deleted parent, and names a task's project only if that project's page is loaded.
  *Frontend:* names projects from the loaded list and the trash itself. *Fix:* add
  `taskNumber`, `projectKey`, `projectName` and `parentTaskId` to task items.
- **Trash has no paging** (M14). `GET /trash` returns at most 100 items. *Frontend:* says
  older ones are hidden. *Fix:* keyset paging on `(deleted_at, id)`.
- **The export has no end marker** (M14). A stream cut off exactly between two lines looks
  complete. *Frontend:* catches connection errors and a last line without its newline.
  *Fix:* finish with `{"type":"end","counts":{…}}`. Also, the file name ends in `.gz`
  while `Content-Encoding: gzip` makes browsers unzip it; the frontend names the file
  itself.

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

## Ready to type: fix 1 (M15)

Written out in full (from when PJ typed backend code; now the assistant can apply it in
phase 2). Fixes the entry "`GET /users/me`
doesn't say whether MFA is on or a password exists" above. `UserRecord` already loads
`password_hash`; the MFA state comes from `mfaRepository.isTotpEnabled`, which exists. The
hash itself never leaves the service.

**1. `backend/src/modules/users/user.schema.ts`:** two fields on `UserProfileResponse`:

```ts
export interface UserProfileResponse {
  id: string;
  email: string;
  fullName: string;
  isVerified: boolean;
  timezone: string;
  locale: string;
  avatarUrl: string | null;
  createdAt: Date;
  /** False for SSO-only accounts: no password to change or re-enter. */
  hasPassword: boolean;
  /** TOTP turned on (set up and confirmed with a code). */
  mfaEnabled: boolean;
}
```

**2. `backend/src/modules/users/user.service.ts`:** import the MFA repository, pass the
state through `toUserProfileResponse`, and fill it in both methods that return a profile:

```ts
import { mfaRepository } from "../auth/mfa.repository";
```

```ts
function toUserProfileResponse(user: UserRecord, mfaEnabled: boolean): UserProfileResponse {
  return {
    id: user.id,
    email: user.email,
    fullName: user.full_name,
    isVerified: user.is_verified,
    timezone: user.timezone,
    locale: user.locale,
    avatarUrl: user.avatar_url,
    createdAt: user.created_at,
    hasPassword: user.password_hash !== null,
    mfaEnabled,
  };
}
```

```ts
  async getProfile(userId: string): Promise<UserProfileResponse> {
    const user = await userRepository.findById(userId);
    if (!user) {
      throw new NotFoundError("User not found", "USER_NOT_FOUND");
    }
    return toUserProfileResponse(user, await mfaRepository.isTotpEnabled(userId));
  }

  async updateProfile(userId: string, input: UpdateProfileInput): Promise<UserProfileResponse> {
    const updated = await userRepository.updateProfile(userId, {
      fullName: input.fullName,
      timezone: input.timezone,
      locale: input.locale,
      avatarUrl: input.avatarUrl,
    });
    if (!updated) {
      throw new NotFoundError("User not found", "USER_NOT_FOUND");
    }
    return toUserProfileResponse(updated, await mfaRepository.isTotpEnabled(userId));
  }
```

**3. Tests.** In `backend/tests/integration/sprint1-identity.test.ts`, after
`expect(meRes.body.data.user.isVerified).toBe(true);`:

```ts
      expect(meRes.body.data.user.hasPassword).toBe(true);
      expect(meRes.body.data.user.mfaEnabled).toBe(false);
      expect(meRes.body.data.user).not.toHaveProperty("passwordHash");
      expect(meRes.body.data.user).not.toHaveProperty("password_hash");
```

In `backend/tests/integration/sprint2-mfa.test.ts`, after `expect(enableRes.status).toBe(200);`:

```ts
      const meAfterEnable = await request(app)
        .get("/api/v1/users/me")
        .set("Authorization", `Bearer ${accessToken}`);
      expect(meAfterEnable.status).toBe(200);
      expect(meAfterEnable.body.data.user.mfaEnabled).toBe(true);
```

Run: `npx vitest run tests/integration/sprint1-identity.test.ts
tests/integration/sprint2-mfa.test.ts tests/integration/security-events.test.ts` (the last
also reads the profile).

**After it lands (frontend):** make `hasPassword` and `mfaEnabled` required in
`userProfileSchema` (`src/lib/api/responses.ts`), delete this section and the gap entry,
then build M15's MFA section.

Fixes 2 and 3 get written out here the same way when their turn comes.

---

**Not a gap, but easy to trip on:** `PATCH /tasks/{id}` *merges* `customFieldValues` into the
stored object (`custom_field_values || $new`). Send only changed keys, `null` to clear one.
