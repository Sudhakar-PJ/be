# Session manager: code shape

The shape `src/lib/api/session.ts` should take. It is a sketch of the moving parts and their
order, not code to paste: adapt names and types to the generated schema. Every rule here
exists because refresh rotation is single-use and a duplicate refresh revokes the session
family (`TOKEN_REUSE_DETECTED`).

## State

```ts
let accessToken: string | null = null;      // memory only
let expiresAtMs = 0;                        // from the JWT `exp` claim
let inFlight: Promise<string | null> | null = null;   // single-flight within this tab
let refreshTimer: ReturnType<typeof setTimeout> | undefined;

const channel = new BroadcastChannel("saas-session");
// messages: { type: "token", token, expiresAtMs } | { type: "signed-out" }
```

Nothing here goes into React state, the Query cache, or any storage. Components read session
status through a small subscribe/getSnapshot store (`useSyncExternalStore`) that exposes
`status: "unknown" | "signed-in" | "signed-out"` and the user, never the token.

## Reading the expiry

```ts
function readExp(token: string): number {
  const payload = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
  return payload.exp * 1000;
}
```

No signature check client-side: the server verifies. The payload is only used for timing.

## Setting a token (after login, MFA verify, OIDC callback, refresh)

```ts
function setToken(token: string, { broadcast }: { broadcast: boolean }) {
  accessToken = token;
  expiresAtMs = readExp(token);
  clearTimeout(refreshTimer);
  // Refresh ~2 min before expiry; never schedule into the past.
  const delay = Math.max(expiresAtMs - Date.now() - 2 * 60_000, 5_000);
  refreshTimer = setTimeout(() => void refresh(), delay);
  if (broadcast) channel.postMessage({ type: "token", token, expiresAtMs });
}
```

## Refresh: single-flight + cross-tab lock

```ts
function refresh(): Promise<string | null> {
  inFlight ??= navigator.locks
    .request("saas-refresh", async () => {
      // Another tab may have refreshed while we waited for the lock.
      if (accessToken && expiresAtMs - Date.now() > 2 * 60_000) return accessToken;
      const res = await fetch(`${API_BASE}/api/v1/auth/refresh`, {
        method: "POST",
        credentials: "include",
      });
      if (res.ok) {
        const { data } = await res.json();
        setToken(data.accessToken, { broadcast: true });
        return data.accessToken as string;
      }
      if (res.status === 401) {
        forcedSignOut();        // every 401 from refresh ends the session
        return null;
      }
      throw await toApiProblem(res);   // 429 / 503: caller shows retry state
    })
    .finally(() => { inFlight = null; });
  return inFlight;
}
```

Why both mechanisms: `inFlight` collapses the ten parallel 401s inside one tab into one call;
the Web Lock makes a second tab wait, and the "already fresh?" check inside it means the
second tab reuses the token the first one broadcast instead of rotating again.

`refresh` uses plain `fetch`, not the openapi-fetch client, so the auth middleware never
recurses into itself.

## Listening to other tabs

```ts
channel.onmessage = ({ data }) => {
  if (data.type === "token") setToken(data.token, { broadcast: false });
  if (data.type === "signed-out") clearLocalSession();   // no re-broadcast
};
```

## Boot

On app start `accessToken` is null. Before rendering anything that needs auth, call
`refresh()` once (through the lock). Success: `signed-in`, then load `GET /users/me`.
A 401: `signed-out`, no "session ended" message. A 429/503: show a retry state, not the login
page.

## Sign-out

```ts
function clearLocalSession() {
  accessToken = null;
  expiresAtMs = 0;
  clearTimeout(refreshTimer);
  queryClient.clear();
  emit("signed-out");
}

function forcedSignOut() {
  clearLocalSession();
  channel.postMessage({ type: "signed-out" });
  // the router listens for "signed-out" and redirects to /login?returnTo=<validated path>
}

async function logout() {
  // Server first: it denylists the access token and clears the cookie.
  await fetch(`${API_BASE}/api/v1/auth/logout`, {
    method: "POST",
    credentials: "include",
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
  }).catch(() => {});      // sign out locally even if the call fails
  forcedSignOut();
}
```

## The auth middleware (openapi-fetch)

```ts
const pristine = new WeakMap<Request, Request>();   // original → unsent clone, for one retry

const authMiddleware: Middleware = {
  async onRequest({ request }) {
    if (accessToken) request.headers.set("Authorization", `Bearer ${accessToken}`);
    pristine.set(request, request.clone());          // body is still unread here
    return request;
  },
  async onResponse({ request, response }) {
    if (response.status !== 401) return response;
    const problem = await peekProblem(response);      // reads response.clone()
    if (problem?.code === "TOKEN_REVOKED") { forcedSignOut(); return response; }
    if (!["TOKEN_EXPIRED", "INVALID_TOKEN", "MISSING_TOKEN"].includes(problem?.code ?? "")) {
      return response;       // INVALID_CREDENTIALS, MFA_*: the caller handles it
    }
    const token = await refresh();
    const retry = pristine.get(request);
    if (!token || !retry) return response;           // signed out, or already a retry
    retry.headers.set("Authorization", `Bearer ${token}`);
    const second = await fetch(retry);               // plain fetch: no middleware, no loop
    if (second.status === 401) forcedSignOut();      // a second 401 ends the session
    return second;
  },
};
```

Notes:
- Cloning in `onRequest` keeps an unread copy of the body for the single retry; the retry
  goes through plain `fetch`, so it cannot trigger another refresh.
- Keep this middleware **last** in `api.use(...)` order for `onRequest` purposes, or have the
  tenant/correlation middlewares run before the clone is taken, so the retry carries the same
  `X-Tenant-ID`, `Idempotency-Key` and `If-Match` headers. Check openapi-fetch's middleware
  order (request hooks run in registration order) when wiring it.
- Never add custom marker headers to requests: anything outside the backend's CORS
  `allowedHeaders` fails the preflight.

## What can go wrong

| Symptom | Cause |
|---|---|
| Users signed out after opening a second tab | Refresh without the Web Lock, or the lock without the "already fresh?" check |
| Signed out exactly 15 min after login in dev | App and API on different sites (dev not proxied), so the cookie never travels |
| Refresh loop, then 429 | Treating `TOKEN_EXPIRED` from `/auth/refresh` as "refresh again" |
| Re-auth modal logs the user out | 401 `INVALID_CREDENTIALS` sent through the refresh path |
| Token visible in devtools Application tab | Stored in web storage: move it back to the module variable |
