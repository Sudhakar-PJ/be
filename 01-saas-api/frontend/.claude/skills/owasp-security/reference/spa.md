# Security rules for this SPA

The app: React + Vite SPA, TanStack Router/Query, talking to the 01-saas-api backend with a
15-minute access token held in memory and a rotating, single-use, HttpOnly,
`SameSite=Strict` refresh cookie (see the `api-session` skill). XSS is the main threat to the
token: anything that runs script in the page can read it and act as the user in every
workspace they belong to. Most rules below exist to keep script out, or to keep secrets out of
places script, logs and third parties can reach.

"Notes §n" refers to sections of `01-saas-api/frontend/BACKEND_INTEGRATION_NOTES.md`.

## 1. Tokens live in memory only

- The access token is a module-level variable in `src/lib/api/session.ts`. It is never written
  to localStorage, sessionStorage, IndexedDB, a JS-set cookie, the URL, React state, the Query
  cache, or a log line.
- The refresh token is the backend's HttpOnly cookie; JS never sees it, and that is intended.
- Third-party examples (including Playwright docs) often show `localStorage.setItem('token',
  …)`. This app never does that, in app code or in tests.

## 2. Sign-out clears everything, everywhere

On manual sign-out and on every forced sign-out code (`api-session` rule 5), in one function:

1. clear the in-memory token and cancel the refresh timer;
2. `queryClient.clear()` (cached workspace data belongs to the old session);
3. clear any per-user UI state kept outside the cache (e.g. a zustand store, drafts);
4. post `{ type: "signed-out" }` on the session `BroadcastChannel` so every tab does the same;
5. navigate to `/login`.

This is ASVS 14.3.1 (clear authenticated data from client storage when the session ends).

## 3. Return URLs: same-origin paths only

The login page takes `?returnTo=` so users land back where they were (Notes §3, §4).
Unvalidated, it is an open redirect: a phishing link that signs the user in and then sends
them to an attacker's look-alike.

```ts
export function safeReturnTo(raw: string | null | undefined, fallback = "/"): string {
  if (!raw) return fallback;
  // must be a path on this origin: "/x" yes; "//evil.com", "/\evil.com", "https://…" no
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return fallback;
  try {
    const url = new URL(raw, window.location.origin);
    if (url.origin !== window.location.origin) return fallback;
    return url.pathname + url.search + url.hash;
  } catch {
    return fallback;
  }
}
```

- Navigate with the router (`navigate({ to: safeReturnTo(...) })`), never
  `window.location = returnTo` with the raw value.
- Don't put a `returnTo` that contains a token (invite, reset) back into a URL that is logged;
  keep the invite token in the route path only for the invite flow that needs it.
- **OIDC:** `GET /auth/oidc/:provider` returns `authorizationUrl`. Before
  `window.location.assign(authorizationUrl)`, check its origin against the provider's
  configured issuer origin (an allowlist in config). It comes from our server, but checking
  costs one line and closes a redirect if that response is ever tampered with.

## 4. Tokens in email links

Verify-email (`/verify-email?token=`), reset-password (`/reset-password?token=`) and invitation
(`/invitations/:token`) links carry bearer secrets (Notes §4).

- Read the token once on mount, then immediately `history.replaceState(null, "",
  pathWithoutToken)` (for the invite page, keep the route but drop it from anything reported).
- The host sends `Referrer-Policy: strict-origin-when-cross-origin`, so even before the
  replace, navigating to another site doesn't leak the path or query.
- The error tracker's `beforeSend` (and breadcrumbs) strip `token=` query values and
  `/invitations/<token>` path segments; analytics never receive these URLs.
- These pages load no third-party scripts.

## 5. Show-once secrets

TOTP secret and QR, backup codes, webhook signing secrets (`whsec_…`) and PAT raw tokens are
returned once (Notes §6, §11). The UI side (copy button, "I've saved them" confirmation) is the
`forms` skill's; the containment rules are here:

- Keep the secret in the dialog component's local state only.
- Don't let it sit in the Query cache: use `useMutation` (results are not cached by key) and
  don't `setQueryData` the response; drop it from the mutation state when the dialog closes
  (`mutation.reset()`).
- Never log it, never put it in a toast, the URL, analytics, or the error tracker (scrub
  mutation responses in `beforeSend`).
- Clear it on close and on unmount. Closing without confirming asks "Have you saved it?".

## 6. Cross-window messages

If anything uses `postMessage` (SSO popup, embedded widget):

```ts
window.addEventListener("message", (e) => {
  if (e.origin !== EXPECTED_ORIGIN) return;           // exact match, not includes/startsWith
  const msg = MessageSchema.safeParse(e.data);         // zod
  if (!msg.success) return;
  // …
});
otherWindow.postMessage(payload, EXPECTED_ORIGIN);     // never "*" for anything sensitive
```

## 7. Raw HTML and URLs from data

- Render user content as text (`{value}`); React escapes it.
- `dangerouslySetInnerHTML` only with DOMPurify-sanitized HTML, sanitized at render time.
- Links built from data (task descriptions, webhook URLs, profile links) only render as links
  for `https:`/`http:`/`mailto:`; anything else renders as text.

## 8. CSP and security headers (production)

Set by the static host (Cloudflare Pages `_headers`, Netlify `_headers`, nginx, Vercel config)
as **HTTP headers**. `frame-ancestors`, HSTS and `X-Content-Type-Options` are ignored in a
`<meta>` tag, so they can't live in `index.html`.

Starting policy for the production build (tighten, never loosen without a reason):

```
Content-Security-Policy:
  default-src 'self';
  script-src 'self';
  style-src 'self' 'unsafe-inline';
  img-src 'self' data: blob:;
  font-src 'self';
  connect-src 'self' https://api.<domain>;
  object-src 'none';
  base-uri 'none';
  form-action 'self';
  frame-ancestors 'none'
Strict-Transport-Security: max-age=31536000; includeSubDomains
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: camera=(), microphone=(), geolocation=()
```

- **Dev vs prod:** the Vite dev server injects inline scripts for HMR; apply the CSP to the
  production build only (host headers), never to the dev server.
- **`script-src 'self'`** works because Vite emits external script files. Keep it that way: no
  inline `<script>` in `index.html`, no `eval`-based libraries.
- **`style-src 'unsafe-inline'`**: Radix/shadcn components set inline `style` attributes
  (popper positioning, CSS variables like `--radix-popover-content-transform-origin`). CSP
  cannot nonce `style` attributes, so `'unsafe-inline'` for styles is the accepted trade-off.
  It doesn't allow script; style injection is far less dangerous than script injection.
- **`connect-src`** must list the API origin when the API is on another subdomain
  (`api.<domain>`); with a same-origin proxy, `'self'` is enough. Add the error tracker's
  ingest origin if one is used.
- **Fonts and images** are self-hosted (`'self'`); add an origin only when a real need
  appears.
- Trusted Types (`require-trusted-types-for 'script'`) is a later hardening step; check that
  every dependency is compatible first.
- `Cache-Control: no-cache` on `index.html`; long-lived immutable caching on hashed assets.

## 9. Build and environment

- **`VITE_*` variables are public:** they are inlined into the bundle that every visitor
  downloads. Only public values (API URL, public DSN, feature flags). No secrets anywhere in
  `src/` or in `.env` files the build reads.
- **Source maps:** don't serve them publicly from the production host. If an error tracker
  needs them, upload them to the tracker at build time and delete them from the deployed
  output (`build.sourcemap: "hidden"`).
- Dev-only code (React Query devtools, MSW browser worker, test helpers) is behind
  `import.meta.env.DEV` or lazy-loaded so it is tree-shaken from production.

## 10. Dependencies

- Commit the lockfile; CI and production builds install with `npm ci` (fails on a mismatch
  instead of rewriting the lock).
- Before adding a package: check the exact name (typosquats), maintenance, weekly downloads,
  and whether it ships install scripts. Prefer what's already installed (ponytail).
- `npm audit --omit=dev` on every dependency change; triage high/critical findings by
  reachability rather than blindly upgrading. `npm audit signatures` verifies registry
  signatures.
- No scripts from CDNs at runtime; if one is ever needed, pin the version and add SRI.
- GitHub Actions: pin third-party actions to a commit SHA, declare `permissions:` explicitly.
  Details: [`config-and-supply-chain.md`](config-and-supply-chain.md).
