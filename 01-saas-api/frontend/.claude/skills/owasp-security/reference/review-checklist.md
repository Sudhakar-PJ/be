# Security review checklist (frontend)

Coverage list for step 3 of the review workflow in `../SKILL.md`. Skip sections the change
does not touch. A checked-off gap is a lead to trace, not a finding: run it through the
triage rubric before reporting it. The rules behind most items are in [`spa.md`](spa.md).

## Output and DOM (A05)
- [ ] No raw HTML sinks fed by API or URL data (`dangerouslySetInnerHTML`, `innerHTML`,
      `outerHTML`, `insertAdjacentHTML`, `document.write`)
- [ ] If rich text is ever rendered as HTML, it goes through a sanitizer (DOMPurify) with an
      allowlist, at render time
- [ ] `href`/`src` built from data only accept `http:`/`https:`/`mailto:` (no `javascript:`,
      `data:` for links)
- [ ] No `eval`, `new Function`, or string arguments to `setTimeout`/`setInterval`
- [ ] Markdown renderers configured with raw HTML disabled
- [ ] Links to external URLs use `rel="noopener noreferrer"` when `target="_blank"`

## Tokens and session (A07)
- [ ] Access token only in the session module's memory; nothing in localStorage,
      sessionStorage, IndexedDB, cookies set by JS, the URL, or the Query cache
- [ ] Refresh goes through the single-flight, cross-tab path in `api-session`
- [ ] Sign-out (manual or forced) clears the token, the refresh timer, the Query cache and
      tab-sync state, and tells other tabs
- [ ] 401 `INVALID_CREDENTIALS` in a re-auth flow is not treated as session expiry
- [ ] Password fields allow paste and password managers (`autocomplete="current-password"` /
      `"new-password"`)

## URLs and navigation (A01)
- [ ] Every `returnTo`/redirect target goes through the same-origin path validator
- [ ] Email-link tokens are read once, removed from the URL with `history.replaceState`, and
      never logged or reported
- [ ] OIDC `authorizationUrl` origin checked against the configured provider before navigating
- [ ] No sensitive data placed in URLs the app builds (search params, hash)

## Access control in the UI (A01)
- [ ] Hidden or disabled UI is a convenience; every action still handles the server's 403
- [ ] No role, plan or permission read from the URL or storage and trusted
- [ ] PRIVATE project 404s are rendered as "not found", not as an access-denied leak

## Secrets shown once (A06)
- [ ] Backup codes, TOTP secret/QR, webhook `whsec_` secrets and PAT raw tokens live only in
      component state of the dialog that shows them
- [ ] They are not in the Query cache (mutation results cleared or `gcTime: 0`), persisters,
      logs, analytics or the error tracker
- [ ] State is cleared when the dialog closes

## Cross-window (A08)
- [ ] Every `message` listener checks `event.origin` against an exact allowlist and validates
      `event.data` with a schema
- [ ] `postMessage` calls name an explicit target origin, never `"*"` for anything sensitive
- [ ] Data read from web storage is validated before use (it may be stale or tampered with)

## Configuration and build (A02)
- [ ] No secrets in `VITE_*` variables or anywhere in `src/` (everything there ships)
- [ ] Production CSP, HSTS, `nosniff`, `Referrer-Policy` and `frame-ancestors` set by the host
- [ ] Dev-only tools (React Query devtools, MSW worker, test helpers) excluded from the
      production bundle
- [ ] Source maps not publicly served, or the decision to serve them is deliberate

## Dependencies and CI (A03)
- [ ] Lockfile committed; CI installs with `npm ci`
- [ ] New packages checked: real name (no typosquat), maintained, no surprising install script
- [ ] `npm audit` clean of high/critical in production dependencies, or each one triaged
- [ ] Third-party scripts self-hosted or loaded with Subresource Integrity
- [ ] GitHub Actions pinned to commit SHAs, `permissions:` least privilege, no
      `pull_request_target` on fork code

## Errors and telemetry (A09/A10)
- [ ] Errors shown to users are the problem `title`/`detail` plus the correlation ID, never a
      stack trace
- [ ] Error tracker `beforeSend` strips tokens from URLs and drops request bodies/headers
- [ ] No `console.log` of tokens, secrets or full API responses in shipped code
- [ ] Failure paths fail closed: a failed permission or data fetch shows an error state, not
      stale privileged data
