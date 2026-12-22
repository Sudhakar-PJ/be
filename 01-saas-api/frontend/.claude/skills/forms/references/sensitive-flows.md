# Sensitive form flows

Two flows that look like ordinary forms but carry extra rules: re-entering the password for a sensitive action, and showing a secret exactly once. Source: `BACKEND_INTEGRATION_NOTES.md` §6, §11, §12.

## Re-authentication (`REAUTH_REQUIRED`)

These endpoints need `currentPassword` in the body when the account has a password:

| Endpoint | Body |
| --- | --- |
| `POST /auth/mfa/totp/setup` | `{ currentPassword }` |
| `POST /auth/mfa/totp/enable` | `{ code, currentPassword }` |
| `POST /auth/mfa/backup-codes/generate` | `{ currentPassword }` |
| `POST /users/me/anonymize` (delete account) | `{ currentPassword }` |

Flow:

1. Send the request. If it returns **`403 REAUTH_REQUIRED`**, open a re-auth dialog with one password field (`type="password" autoComplete="current-password"`), then resend the same request with `currentPassword`.
2. **`401 INVALID_CREDENTIALS` inside this flow means a wrong password**, not an expired session. Show it on the password field ("Password is incorrect") and keep the dialog open. The API client's session handling must not treat this 401 as a sign-out: it branches on `code` (see `api-session`).
3. **SSO-only accounts** have no password. On `REAUTH_REQUIRED`, explain that they need to sign in again with their provider, send them through SSO with a return URL to this screen, then retry. They must have signed in within the last 10 minutes; refreshing the session does not reset that window.
4. The password lives only in the dialog's form state. It is never stored, logged, put in the query cache or kept after the dialog closes.

Delete account also fails with **`409 SOLE_OWNER_CANNOT_ANONYMIZE`** while the user is the only owner of a workspace: say which workspaces, and link to transferring ownership.

## Show-once secrets

Shown exactly once, in the create (or setup/regenerate) response, with no way to show them again:

- MFA backup codes
- the TOTP secret and its QR code
- the webhook signing secret (`whsec_…`)
- personal access tokens (the raw token)

Rules:

- **Display in a dialog the user must confirm.** Copy buttons for each value (and "Copy all" for backup codes), plus a "Download" for backup codes. The close action is a checkbox-gated "I've saved these" button. Escape and outside click don't close it until the box is ticked.
- **Keep the secret out of every cache and log.** Call the endpoint with `useMutation`, but don't return the secret from `mutationFn`: the mutation cache keeps a result for minutes after the component is gone. Hand it to a `reveal(secret)` callback that sets component state, and return the rest (see `features/integrations/tokens-api.ts`). Show it with `components/secret-dialog.tsx`. Send one Idempotency-Key per dialog opening on a create that returns a secret: since 2026-12-22 the API stores only the outcome, never the secret, and a replay answers 409 `IDEMPOTENT_REPLAY_SECRET_WITHHELD`. Explain that the item was created but its secret can't be shown again, and refetch the list so the user can revoke it (token) or rotate its secret (webhook). Never write it into the TanStack Query cache (no `setQueryData` with it, no `queryKey` that holds it), never into localStorage/sessionStorage, the URL, `console`, analytics or the error tracker.
- **Clear it when the dialog closes:** reset the mutation (`mutation.reset()`) and drop any local state that held it, so it doesn't survive in memory or in React DevTools after the user is done.
- **Lists show only what the API returns afterwards** (token prefix, webhook URL, created date), never the secret.
- **Regenerating** (backup codes, webhook secret) invalidates the old value: say so in the confirm step before calling the endpoint, and treat it as a re-auth flow when the endpoint is in the table above.
- **TOTP setup** shows the QR and the secret as text (for manual entry), then asks for a code from the app (`InputOTP`, `autoComplete="one-time-code"`) before enabling. Backup codes come after enabling, in the show-once dialog.
