# Problem codes → client action

Every error body is an RFC 9457 problem with a `code`. Branch on `code`; `status` alone is
ambiguous (a 401 can mean "refresh", "sign out" or "wrong password"). Codes verified against
`01-saas-api/backend/src` on 2026-12-09. When the backend adds a code, add a row here.

Columns: **Where** = where the code can appear. **Action** = what the client does.
"Central" = handled once in the client middleware or app shell, not per page.

## Session (central)

| Code | Status | Where | Action |
|---|---|---|---|
| `TOKEN_EXPIRED` | 401 | normal call | Refresh (single-flight), retry once |
| `TOKEN_EXPIRED` | 401 | `/auth/refresh` | Forced sign-out (session hit its absolute expiry) |
| `INVALID_TOKEN` | 401 | normal call | Refresh, retry once (covers a rotated signing key) |
| `MISSING_TOKEN` | 401 | normal call | Refresh, retry once; a second one is a client bug |
| `TOKEN_REVOKED` | 401 | normal call | Forced sign-out (password change/reset, erasure, logout elsewhere) |
| `INVALID_REFRESH_TOKEN` | 401 | `/auth/refresh` | Forced sign-out |
| `TOKEN_REUSE_DETECTED` | 401 | `/auth/refresh` | Forced sign-out (the session family is revoked) |
| `REFRESH_TOKEN_REQUIRED` | 401 | `/auth/refresh` | Forced sign-out (no cookie: never signed in, or cookie expired) |
| `USER_NOT_FOUND` | 401 | `/auth/refresh` | Forced sign-out |
| `AUTH_REVOCATION_UNAVAILABLE` | 503 | any authenticated call | Retry state with backoff. **Keep the session** |
| `AUTH_REQUIRED` / `UNAUTHORIZED` | 401 | auth-guarded routes | Treat as `MISSING_TOKEN` |

On boot, a forced-sign-out code from the first refresh just means "not signed in": show the
login page without a "session ended" notice.

## Sign-in flows (returned to the calling screen)

| Code | Status | Action |
|---|---|---|
| `INVALID_CREDENTIALS` | 401 | Wrong email/password, or wrong current password in the re-auth modal. Show inline. Never refresh, never sign out |
| `MFA_TOKEN_USED` | 401 | Restart login |
| `MFA_TOKEN_LOCKED` | 401 | 5 wrong codes on this token: restart login |
| `MFA_TOKEN_EXPIRED` | 401 | Restart login |
| `MFA_LOCKED` | 429 | 10 wrong codes in 15 min: "try later" |
| `MFA_UNAVAILABLE` | 503 | Retry later; not a wrong code |
| `REAUTH_REQUIRED` | 403 | Re-auth modal (`forms`); SSO-only accounts go through SSO again (10-minute window) |
| `EMAIL_NOT_VERIFIED` | 403 | Invitation accept: "verify your email to join" + resend, keep the invite token in the return URL |
| `INVITATION_EMAIL_MISMATCH` | 403 | Offer to switch account |
| `INVALID_INVITATION` | 404 (preview) / 400 (accept) | Invite expired or revoked |
| `INVITATION_ALREADY_USED` | 409 | Invite already used |
| `OIDC_STATE_MISMATCH` | 401 | Restart SSO in this browser |
| `OIDC_INVALID_STATE` | 401 | Expired/replayed: restart SSO |
| `OIDC_EMAIL_NOT_VERIFIED` | 403 | Provider account email unverified |
| `OIDC_PROVIDER_NOT_CONFIGURED` | 400 | Hide or disable that provider |
| `OIDC_MISSING_PARAMS` | 400 | Callback page reached without `code`/`state` |

Sign-up, login and the other credential endpoints are limited to 20/min per IP: a 429 there
is shown on the form, not retried.

## Workspace (central)

| Code | Status | Action |
|---|---|---|
| `MFA_SETUP_REQUIRED` | 403 | Workspace enforces 2FA: send to MFA setup, then retry |
| `MFA_REQUIRED` | 403 | This session didn't pass 2FA: sign out, sign in again |
| `SSO_REQUIRED` | 403 | Send through SSO sign-in |
| `SSO_DOMAIN_NOT_ALLOWED` | 403 | Email domain not allowed in this workspace |
| `TENANT_ACCESS_DENIED` | 403 | Drop the workspace from the switcher, move to another |
| `INSUFFICIENT_PERMISSIONS` | 403 | Show "not allowed", refetch the membership (role may have changed) |
| `PROJECT_LEAD_REQUIRED` | 403 | Only admins or the project lead may change visibility/lead |
| `MISSING_TENANT_HEADER` / `INVALID_TENANT_ID` / `TENANT_CONTEXT_REQUIRED` | 400 | Client bug: report with the correlation ID |

PRIVATE projects return **404**, not 403, to non-members: show "not found".

## Writes

| Code | Status | Action |
|---|---|---|
| `VALIDATION_ERROR` | 422 | Map `errors[]` (`{ field, message }`, `field` like `body.email`) onto form fields (`forms`) |
| `IDEMPOTENCY_KEY_PAYLOAD_MISMATCH` | 422 | Key reused with a different body: new key, resubmit |
| `IDEMPOTENCY_IN_FLIGHT` | 409 | First attempt still running, or a 4xx's key release hasn't landed yet: wait ~1 s, retry with the same key |
| `IDEMPOTENCY_UNAVAILABLE` | 503 | Backoff and retry with the same key |
| `MISSING_IDEMPOTENCY_KEY` | 400 | Client bug: the endpoint requires a key |
| `TASK_CONCURRENCY_CONFLICT` | 409 | Refetch, conflict UI, retry with the new version |
| `PRECONDITION_FAILED` | 412 | Same as above (If-Match path) |
| `MISSING_CONCURRENCY_VERSION` | 400 | Client bug: send `If-Match` or `version` |
| `PROJECT_KEY_ALREADY_EXISTS` | 409 | Inline on the key field |
| `CIRCULAR_HIERARCHY_DETECTED` / `INVALID_ISSUE_TYPE_CHANGE` | 409 / 400 | Inline validation message |
| `PARENT_PROJECT_DELETED` / `PARENT_TASK_DELETED` | 409 | Trash restore: restore the parent first, link to it |
| `SOLE_OWNER_CANNOT_ANONYMIZE` | 409 | Transfer ownership before deleting the account |
| `RESOURCE_CONFLICT` | 409 | Unique constraint: show inline if the field is known, else toast |
| `TRANSACTION_CONFLICT` | 409 | Serialization conflict, `Retry-After: 1`: retry like a 503 |
| `CONSTRAINT_VIOLATION` / `INVALID_REFERENCE` / `INVALID_INPUT_SYNTAX` | 422/400/400 | Toast with correlation ID |

## Load

| Code | Status | Action |
|---|---|---|
| `RATE_LIMIT_EXCEEDED` | 429 | Wait `Retry-After`; on FREE plans name the workspace limit |
| `SERVICE_OVERLOADED` | 503 | Backoff with jitter; GETs auto-retry, writes only with an Idempotency-Key |

Anything else: generic error toast with the `title`, the `detail` if present, and a "copy
details" action carrying the `correlationId`.
