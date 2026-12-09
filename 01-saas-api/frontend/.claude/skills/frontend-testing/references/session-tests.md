# Tests for the API client and session manager

These are the behaviours that, if broken, sign users out or duplicate data. Each one gets a
test before the session module is considered done. The behaviour itself is specified in the
`api-session` skill.

## The refresh race (must pass)

**Ten parallel 401s in one tab → exactly one refresh call; all ten requests succeed.**

```ts
it("collapses concurrent 401s into one refresh", async () => {
  let refreshCalls = 0;
  let current = "expired-token";
  server.use(
    http.post("*/api/v1/auth/refresh", () => {
      refreshCalls++;
      current = makeJwt({ expInSeconds: 900 });
      return HttpResponse.json({ status: "success", data: { accessToken: current } });
    }),
    http.get("*/api/v1/projects", ({ request }) =>
      request.headers.get("Authorization") === `Bearer ${current}`
        ? HttpResponse.json({ status: "success", data: { items: [], pageInfo: {} } })
        : problem(401, "TOKEN_EXPIRED"),
    ),
  );
  setToken("expired-token", { broadcast: false });

  const results = await Promise.all(
    Array.from({ length: 10 }, () => api.GET("/api/v1/projects", { headers: tenant })),
  );

  expect(refreshCalls).toBe(1);
  expect(results.every((r) => r.response.ok)).toBe(true);
});
```

`makeJwt` builds an unsigned JWT-shaped string with an `exp` claim; the client only reads the
payload.

**Two tabs.** Simulate a second tab by creating a second session-manager instance (export a
factory for tests) sharing the same `navigator.locks` and `BroadcastChannel` name. Trigger a
refresh in both at once: exactly one network refresh; the second instance ends with the token
the first broadcast.

jsdom provides neither `navigator.locks` nor a cross-instance `BroadcastChannel` reliably. In
`setup.ts`, install small in-memory fakes:
- `navigator.locks.request(name, cb)`: a per-name promise queue.
- `BroadcastChannel`: a registry keyed by channel name that delivers `postMessage` to every
  other instance (async, via `queueMicrotask`).

## Forced sign-out

For each of `INVALID_REFRESH_TOKEN`, `TOKEN_REUSE_DETECTED`, `REFRESH_TOKEN_REQUIRED`,
`TOKEN_EXPIRED`, `USER_NOT_FOUND` returned **by `/auth/refresh`**, and `TOKEN_REVOKED` returned
by a normal call (`it.each`):
- the token is cleared and the refresh timer cancelled;
- `queryClient` is empty;
- `{ type: "signed-out" }` was broadcast;
- the router is at `/login?returnTo=<the previous path>`.

## Must-not-sign-out cases

- `401 INVALID_CREDENTIALS` from `POST /auth/mfa/totp/setup` (re-auth): the error reaches the
  caller, no refresh call is made, the session stays.
- `503 AUTH_REVOCATION_UNAVAILABLE`: session stays; the query shows a retry state and retries
  with backoff.
- A 429 from refresh: session stays (`status` unchanged), the UI shows a retry state.

## Retry once

A normal call gets `401 TOKEN_EXPIRED`, refresh succeeds, the retry also gets 401 → forced
sign-out, and the request was sent exactly twice (no loop).

## Boot

- No cookie: refresh returns `401 REFRESH_TOKEN_REQUIRED` → status `signed-out`, no
  "session ended" message.
- Valid cookie: refresh succeeds, then `GET /users/me` runs, status `signed-in`.

## Proactive refresh

With fake timers: set a token expiring in 15 min; advance 12 min 59 s → no refresh; advance
past 13 min → one refresh.

## 429 / 503 policy

- `429 RATE_LIMIT_EXCEEDED` with `Retry-After: 5` on a GET: not retried automatically; the
  thrown `ApiProblem` has `retryAfterSeconds: 5`.
- `503 SERVICE_OVERLOADED` on a GET: retried with backoff up to 3 times, succeeds on the
  third → UI shows data.
- `503` on a POST **without** an Idempotency-Key: not retried.

## Idempotency-Key

- The create mutation sends an `Idempotency-Key` header; a network error then a retry sends
  the **same** key (record headers in the handler).
- After a 2xx, the next create sends a **new** key.
- `422 IDEMPOTENCY_KEY_PAYLOAD_MISMATCH` → the next attempt uses a new key.

## ETag / If-Match

- Updating a task sends `If-Match: "v<version>"` matching the loaded task.
- `412 PRECONDITION_FAILED` → the task is refetched and the conflict UI shows both values;
  choosing "keep mine" resends with the new version.

## Tenant header

- A workspace-scoped request carries `X-Tenant-ID` equal to the route's `workspaceId`.
- After switching workspace, the old workspace's queries are gone from the cache.
- `403 TENANT_ACCESS_DENIED` removes the workspace from the switcher and navigates away.
