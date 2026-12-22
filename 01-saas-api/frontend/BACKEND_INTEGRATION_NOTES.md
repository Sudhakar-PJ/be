# Backend integration notes for the frontend

Things the 01-saas-api backend does that the frontend has to handle. Most of them
came out of the security and scale reviews (commit `3fa0df3` and later). The full
endpoint reference is the OpenAPI spec at `GET /openapi.json` (Swagger UI at `/docs/`).
This file covers behaviour the spec doesn't spell out.

---

## 1. Deployment shape (decide this first)

- **Same site as the API.** The refresh cookie is `SameSite=Strict`, and the OIDC state
  cookie is `SameSite=Lax`. Serve the frontend on the same registrable domain as the API
  (e.g. `app.example.com` and `api.example.com`) or behind the same origin through a
  proxy (`/api/*` rewrite). On a different site (`example-app.com` calling
  `api.example.com`), the browser won't send the cookies and refresh/SSO will break.
- **`CORS_ORIGIN`** on the backend must be the exact frontend origin (default
  `http://localhost:3000`). Credentials are enabled.
- **Always send cookies**: `fetch(url, { credentials: "include" })` (or axios
  `withCredentials: true`) on every API call, not just auth calls.
- **Readable response headers** (exposed through CORS): `ETag`, `X-Correlation-ID`,
  `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`, `Retry-After`.
- **Allowed request headers**: `Content-Type`, `Authorization`, `X-Tenant-ID`,
  `Idempotency-Key`, `X-Correlation-ID`, `If-Match`. Anything else fails the CORS preflight.

## 2. Response and error format

- Success: `{ "status": "success", "data": ... }`.
- Errors are RFC 9457 problem details (`Content-Type: application/problem+json`):
  `{ type, title, status, detail, instance, code, correlationId, errors? }`.
  **Branch on `code`**, not on `title`/`detail` text. Validation errors are
  **422 `VALIDATION_ERROR`** and carry `errors: [{ field, message }]`; `field` is the zod path
  including the request part (`body.email`, `query.limit`), so strip `body.` before mapping
  onto form fields. (Corrected 2026-12-09: this said 400.)
- Other backend behaviour found while writing the frontend skills (see the `api-session`
  skill for details):
  - Any 401 from `/auth/refresh` (including `TOKEN_EXPIRED` and `USER_NOT_FOUND`) means sign
    out; never refresh again.
  - Two refreshes racing get `TOKEN_REUSE_DETECTED` and revoke the session.
  - MFA setup and backup-code generation count against the 20/min per-IP credential limit.
  - After a 4xx, the Idempotency-Key lock is released asynchronously, so an instant resubmit
    can get `409 IDEMPOTENCY_IN_FLIGHT`; retry after about a second.
  - The refresh response holds only `accessToken`; read its `exp` claim to schedule the next
    refresh.
- Show `correlationId` (also in the `X-Correlation-ID` header) in error toasts or a
  "copy details" action. It's what support uses to find the request in the logs.
- **Correlation IDs**: if you send `X-Correlation-ID`, it must be a UUID. Anything else
  is replaced with a server-generated UUIDv7 and returned in `X-Correlation-ID`.
  Always read the ID from the response, never assume yours was kept.

### 2a. Changes from the gap fixes of 2026-12-22 (evening)

- **Multi-value query params are comma lists only.** Express runs `hpp()`, so `?x=a&x=b`
  reaches handlers as `b`. Applies to task filters, the audit-log `action` filter and
  `assignee`.
- **Problem bodies may carry extension members.** `ApiProblem.extensions` holds them. Today:
  `reason` on `POLICY_WOULD_LOCK_YOU_OUT` (`2fa` | `sso` | `domain`).
- **`UserProfile`** (`/users/me`, its PATCH, and the refresh answer) has `pendingEmail` (the
  address of an unexpired email-change link, or null) and `backupCodesRemaining` (null while
  two-step is off).
- **`POST /auth/mfa/totp/disable`:** password accounts send `password`. SSO-only accounts send
  only `code`, and get `REAUTH_REQUIRED` when their sign-in is over 10 minutes old (show
  `SignInAgain`). A password account that leaves the password out now gets 403
  `REAUTH_REQUIRED`, not 400.
- **Access tokens die with their session:** signing out one session, signing out the others,
  and refresh-token reuse all deny the affected access tokens at once (Redis
  `denylist:sid:<family>`, matched on the JWT `sid`).
- **`GET /tasks` and `/tasks/board`:** `assignee` takes a comma list of `me`, `unassigned` and
  user ids (max 50). `customFieldAny={"field":["a","b"]}` (JSON) matches any option within a
  field and every field across fields (GIN index, migration 036). The app sends
  `customFieldAny` for every custom-field filter; the old `customField` still works.
- **`GET /tenants/{id}/audit-logs`:** `action` is a comma list (exact, or a prefix ending in
  `.`); `from` is inclusive and `to` exclusive (ISO date-time with offset, or a date read as
  UTC midnight). The UI sends local-day bounds.
- **Audit payloads name their subject:** `taskKey`/`title` (task deleted, restored),
  `taskKey`/`otherTaskKey`/`otherTitle` (relations), `projectName`/`projectKey` (project
  deleted, archived, unarchived, restored), `fieldName`/`fieldKey` (custom field deleted),
  `tokenName` (token revoked), `url` (webhook created, updated, deleted). Webhook URLs are
  stored as origin + path only: no userinfo, query or fragment. Older entries lack these
  fields, so the display falls back to its old wording.
- **Trash:** items carry `parentTaskNumber`/`parentTaskTitle` whether or not the parent is in
  the trash; the parent's key is `projectKey-parentTaskNumber`. `POST /trash/{id}/restore`
  answers `{ restored: { id, entityType, title, projectKey, taskNumber, taskKey } }`.
- **Custom field options** are unique ignoring case and surrounding spaces, on create (new)
  and PATCH.

## 3. Sessions and tokens

- **Access token**: RS256 JWT in the JSON body of login/refresh/verify-MFA/SSO
  responses. Lifetime 15 min (`JWT_ACCESS_EXPIRES_IN`). Keep it **in memory only**
  (not localStorage) and send it as `Authorization: Bearer <token>`.
- **Refresh token**: HttpOnly cookie `refreshToken`, path `/api/v1/auth`. JS can't read
  it. That's intended.
- **Refresh is single-use (rotation)**. Replaying an old refresh token returns
  `TOKEN_REUSE_DETECTED` and **revokes the whole session family**. Therefore:
  - **Single-flight refresh**: share one in-flight `POST /auth/refresh` promise across
    all concurrent 401s. With several tabs open, coordinate through `BroadcastChannel`
    or a Web Lock (`navigator.locks.request("refresh", ...)`) so only one tab refreshes
    and the others pick up the new access token.
  - Refresh proactively a little before expiry (e.g. at 13 min) rather than waiting for a 401.
  - Rate limit: **10 refreshes/min per session**, so a refresh loop gets 429.
- **Absolute session lifetime**: refreshing no longer extends a session. After
  `JWT_REFRESH_EXPIRES_IN_DAYS` (default **30 days**) from login the user must sign in
  again, however active they are. Expect `INVALID_REFRESH_TOKEN` then and send the user
  to the login page (keep the current route as a return URL).
- **Forced sign-out codes** (treat as "session over, go to login"): `INVALID_REFRESH_TOKEN`,
  `TOKEN_REUSE_DETECTED`, `REFRESH_TOKEN_REQUIRED`, `TOKEN_REVOKED`.
  `TOKEN_EXPIRED` on an API call means: refresh, then retry once.
- Password change/reset and account erasure revoke all sessions and access tokens
  immediately. The next call returns 401, so handle it like the codes above.
- `AUTH_REVOCATION_UNAVAILABLE` (503): a backend dependency is down. Show a retry
  state, **don't** sign the user out.

## 4. Sign-up, email verification, invitations

- Sign-up returns a session straight away, but the account is **unverified** until the
  emailed link is used (`POST /auth/verify-email`). Show a "verify your email" banner
  with a resend action (`POST /auth/resend-verification`).
- **Accepting an invitation requires a verified email.** `POST
  /invitations/:token/accept` returns `403 EMAIL_NOT_VERIFIED` for unverified accounts.
  Suggested flow on the invite page:
  1. `GET /invitations/:token` (public) to preview workspace and role.
  2. Not signed in: sign up / sign in, then return to the invite page.
  3. On `EMAIL_NOT_VERIFIED`: show "verify your email to join", with resend, and retry
     the accept after verification (keep the invite token in the return URL).
  4. `INVITATION_EMAIL_MISMATCH` (403): signed in with a different address than the one
     invited; offer to switch account.
  5. `INVALID_INVITATION` (400) / `INVITATION_ALREADY_USED` (409): invite expired,
     revoked or already used.
- **Frontend routes the emails link to** (built from the backend's `APP_BASE_URL`):

  | Email | Link | Page should call |
  |---|---|---|
  | Verify email | `/verify-email?token=…` | `POST /auth/verify-email` |
  | Password reset | `/reset-password?token=…` | `POST /auth/reset-password` |
  | Workspace invitation | `/invitations/:token` | `GET /invitations/:token`, then accept |
  | Task assigned | `/projects/:projectId/tasks/:taskId?workspace=:tenantId` | load the task in that workspace |
  | Welcome | `/` | — |

- Invitation, verification and reset tokens are bearer secrets: don't send them to
  analytics, error trackers or third-party scripts. Strip them from URLs you report
  (e.g. Sentry `beforeSend`), and replace the URL with `history.replaceState` once the
  token has been read.

## 5. Login with MFA (TOTP)

- `POST /auth/login` returns either a session or `{ mfaRequired: true, mfaToken }`.
- Then `POST /auth/mfa/verify` with `{ mfaToken, totpCode }` or `{ mfaToken, backupCode }`.
- The `mfaToken` is **single-use** and **attempt-limited**:
  - `MFA_TOKEN_USED`: already used; restart login.
  - `MFA_TOKEN_LOCKED` (401): 5 wrong codes on this token; restart login.
  - `MFA_LOCKED` (429): 10 wrong codes for this user within 15 min; show a "try later" message.
  - `MFA_UNAVAILABLE` (503): retry later; don't count it as a wrong code.
- SSO logins can also return `mfaRequired` (see §7). Use the same screen.

## 6. Re-entering the password for sensitive actions

These endpoints need **`currentPassword`** in the body when the account has a password:

| Endpoint | Body |
| --- | --- |
| `POST /auth/mfa/totp/setup` | `{ currentPassword }` |
| `POST /auth/mfa/totp/enable` | `{ code, currentPassword }` |
| `POST /auth/mfa/backup-codes/generate` | `{ currentPassword }` |
| `POST /users/me/anonymize` (delete account) | `{ currentPassword }` |

- `403 REAUTH_REQUIRED` with no password sent: prompt for it in a modal, then retry.
- `401 INVALID_CREDENTIALS`: wrong password; show it in the modal. **Don't** treat this
  401 as "session expired" (the refresh interceptor must not swallow it, so check `code`).
- **SSO-only accounts** (no password) can't enter one: they must have signed in within the
  last **10 minutes**. On `REAUTH_REQUIRED`, send them through the SSO login again, then
  retry. Refreshing the session does **not** reset this window.
- Backup codes and the TOTP secret/QR are shown **once**. Make the user confirm they've
  saved them before closing the dialog.

## 7. SSO (OIDC)

- Start: `GET /auth/oidc/:provider` returns `{ authorizationUrl, state }` **and sets an
  `oidc_state` cookie**. Call it with `credentials: "include"`, then navigate the
  browser to `authorizationUrl`.
- The callback must be completed **in the same browser** that started the flow.
  Without the cookie it fails with `OIDC_STATE_MISMATCH` (login-CSRF protection).
  The flow has a 10-minute window.
- The callback can return `{ mfaRequired: true, mfaToken }`; continue with §5.
- Other callback failures: `OIDC_INVALID_STATE` (expired/replayed: restart),
  `OIDC_EMAIL_NOT_VERIFIED` (the provider account's email isn't verified),
  `OIDC_PROVIDER_NOT_CONFIGURED`.
- **Providers:** `GET /auth/oidc` (public, not on the credential rate limiter, cacheable
  5 minutes) returns `{ providers: string[] }`, the configured ones. The sign-in and sign-up
  pages show a "Continue with …" button for each provider the app knows (google, microsoft);
  none while it loads or if it fails.
- **Callback (settled 2026-12-22):** with `OIDC_CALLBACK_REDIRECT=true` the API callback
  303s to `${APP_BASE_URL}/sso/callback` with the outcome in the fragment:
  `#status=signed-in` (the app refreshes to start the session; the profile comes with the
  refresh), `#mfaToken=…` (the §5 step, on that page) or `#error=CODE` (shown on
  `/login?ssoError=CODE`). The app strips the fragment at once. `returnTo` survives the round
  trip in sessionStorage (a path only, checked again when read).
- `OIDC_REDIRECT_BASE_URL` must be on the same site as the app's `/api` proxy, or the
  `oidc_state` cookie (set through the app origin) doesn't reach the callback
  (`OIDC_STATE_MISMATCH`) and the refresh cookie doesn't reach the app. Locally the defaults
  work (cookies ignore the port).
- To check in a real browser before production: the refresh cookie is `SameSite=Strict` and is
  set on the 303 that follows the provider's cross-site redirect. If a browser drops it, the
  user sees the `SSO_NO_SESSION` message.
- A user who signs in with SSO on an account that someone registered with a password but
  never verified takes it over: that password is deleted and every other session is
  revoked. No UI is needed; just don't be surprised by it.

## 8. Workspaces (tenants) and workspace policies

- Every workspace-scoped call needs the **`X-Tenant-ID`** header. Keep the active
  workspace in app state (and the URL), and set the header in the API client.
  - `MISSING_TENANT_HEADER` / `INVALID_TENANT_ID` (400): bug in the client.
  - `TENANT_ACCESS_DENIED` (403): no longer a member; drop the workspace from the
    switcher and move to another one.
- **Workspace security policies** answer 403 on *any* workspace call:
  - `MFA_SETUP_REQUIRED`: the workspace enforces 2FA and the user hasn't set it up.
    Send them to MFA setup (§6), then retry.
  - `MFA_REQUIRED`: the user has 2FA, but **this session** didn't pass it (e.g. signed in
    before enrolling). Sign out and sign in again.
  - `SSO_REQUIRED`: the workspace requires SSO and this session used a password.
    Send them through SSO sign-in.
  - `SSO_DOMAIN_NOT_ALLOWED`: their email domain isn't allowed in this workspace.
  Handle these centrally (an interceptor that routes to a "workspace requires X" screen),
  not per page.
- Roles: `OWNER` > `ADMIN` > `MEMBER` > `VIEWER`. Hide actions the role can't do, but
  still handle `INSUFFICIENT_PERMISSIONS` (403). The server is the source of truth, and
  roles can change while a page is open; refetch the membership after such a 403.
- Only workspace admins or the **project lead** may change a project's visibility or lead
  (`PROJECT_LEAD_REQUIRED`). Members can edit everything else.
- PRIVATE projects are invisible to non-members: expect 404 (not 403) for them, and links
  to tasks in them are filtered out of relation lists.

## 9. Writes: idempotency and concurrency

- **Idempotency-Key** is accepted (optional) on create endpoints for projects, tasks,
  PATs and webhooks. Generate a UUID per user action (not per retry) and reuse it when
  retrying after a network error or timeout. That prevents duplicate creates.
  Only successful (2xx) responses are replayed. A 4xx can be retried with the same key
  after fixing the input.
- **Task updates need optimistic concurrency.** Send the task's `version`, either in the
  body or as `If-Match: "v<version>"` (task responses carry an `ETag`).
  - `409 TASK_CONCURRENCY_CONFLICT` (body version) or `412 PRECONDITION_FAILED`
    (`If-Match`): someone else changed the task. Re-fetch and show the user the
    difference, or merge, then retry. Never blindly resend the old version.
- `CIRCULAR_HIERARCHY_DETECTED` / `INVALID_ISSUE_TYPE_CHANGE` (task hierarchy) and
  `PROJECT_KEY_ALREADY_EXISTS` are normal validation outcomes; show them inline.

## 10. Rate limits

- Limits per minute: FREE workspaces share **60/min for the whole workspace** (all
  members and tokens together). PRO 600/min and ENTERPRISE 3,000/min per user or token.
  Login, sign-up and the other credential endpoints: 20/min per IP.
- On `429 RATE_LIMIT_EXCEEDED`: honour `Retry-After` (seconds), back off, and don't
  auto-retry in a tight loop. For FREE workspaces, show a message that names the
  workspace limit (an upgrade prompt fits here).
- `503 SERVICE_OVERLOADED` (with `Retry-After: 1`): the server is shedding load.
  Retry with backoff and jitter (idempotent GETs automatically; writes only with an
  `Idempotency-Key`). Show a "busy, retrying..." state, not an error page.
- Avoid chatty patterns that burn the shared FREE budget: debounce search/autosave,
  batch where an endpoint allows it, don't poll faster than every 30–60 s.

## 11. Webhooks (workspace settings UI)

- Production accepts **https** URLs only. URLs pointing at private or internal
  addresses are rejected at creation (`400`): `localhost`, `*.internal`, `*.local`,
  RFC 1918, link-local/metadata, IPv6 loopback/ULA, and similar.
- Existing subscriptions to such addresses now **fail permanently** on delivery. The
  delivery log shows the failure; the UI should say the URL must be public and offer to
  edit it.
- The signing secret (`whsec_...`) and PAT raw tokens are shown **once** in the create
  response. Make the user copy them before closing; there's no "show again".

## 12. Trash, export, account deletion

- Trash keeps items for **30 days**. Restoring a project brings back the tasks deleted
  with it; restoring a task brings back its subtasks.
  - `PROJECT_KEY_ALREADY_EXISTS` (409): another project now uses that key; ask the user
    to rename one first.
  - `PARENT_PROJECT_DELETED` / `PARENT_TASK_DELETED` (409): restore the parent first;
    offer a link to it.
- Workspace export (`POST /tenants/:id/export`) streams **gzip-compressed NDJSON**. Use a
  download (or stream the response to a file), not `response.json()`. A cut-off file
  means the export failed partway, so tell the user to retry. Large workspaces take a while.
- Delete account (`POST /users/me/anonymize`) needs `currentPassword` (§6) and fails
  with `SOLE_OWNER_CANNOT_ANONYMIZE` (409) while the user is the only owner of any
  workspace. Prompt them to transfer ownership first.

## 13. Things to check after a backend deploy

- Deploying `3fa0df3` signs everyone out once (old tokens lack the new session claims).
  Users in 2FA- or SSO-enforced workspaces see `MFA_REQUIRED` / `SSO_REQUIRED` until they
  sign in again. A clear "please sign in again" screen covers it.
