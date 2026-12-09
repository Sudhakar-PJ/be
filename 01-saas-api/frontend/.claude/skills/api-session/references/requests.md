# Requests: client setup, headers, retries, queries

## Generating the client

```bash
# with the backend running locally (port 4000)
npx openapi-typescript http://localhost:4000/openapi.json -o src/lib/api/schema.d.ts
```

Add it as a package script (`api:generate`) and commit `schema.d.ts`. CI regenerates it and
fails if the diff is non-empty, so a backend change cannot ship with stale types.

```ts
import createClient from "openapi-fetch";
import type { paths } from "./schema";

export const api = createClient<paths>({
  baseUrl: import.meta.env.VITE_API_URL ?? "",   // "" in dev: the Vite proxy serves /api
  credentials: "include",
});
api.use(authMiddleware, tenantMiddleware, correlationMiddleware, problemMiddleware);
```

## Headers

| Header | When | Value |
|---|---|---|
| `Authorization` | every authenticated call | `Bearer <access token>` |
| `X-Tenant-ID` | every workspace-scoped call | `workspaceId` from the current route |
| `Idempotency-Key` | creates: projects, tasks, PATs, webhooks | one `crypto.randomUUID()` per user action |
| `If-Match` | task updates | `"v<version>"` (quotes included), from the `ETag` |
| `X-Correlation-ID` | optional | a UUID; anything else is replaced by the server |

Only these (plus `Content-Type`) pass the CORS preflight. Readable response headers: `ETag`,
`X-Correlation-ID`, `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`,
`Retry-After`.

## Problem parsing

```ts
export type ApiProblem = {
  status: number;
  code: string;                 // branch on this
  title: string;
  detail?: string;
  correlationId?: string;
  errors?: { field: string; message: string }[];   // field: "body.title", "query.limit"…
  retryAfterSeconds?: number;   // from the Retry-After header
};
```

```ts
export function isApiProblem(error: unknown): error is ApiProblem {
  return typeof error === "object" && error !== null
    && typeof (error as ApiProblem).status === "number"
    && typeof (error as ApiProblem).code === "string";
}
```

`errors[].field` is the server's zod path with the request part first (`body.title`,
`query.limit`); `forms` strips `body.` when mapping to fields.

`problemMiddleware` turns every non-2xx into a thrown `ApiProblem` (so TanStack Query sees an
error), reading `correlationId` from the body or the `X-Correlation-ID` header. A response
that is not `application/problem+json` (proxy error page, network failure) becomes
`{ status, code: "NETWORK_ERROR" | "UNEXPECTED_RESPONSE" }`.

## Retries

One policy, used by TanStack Query's `retry`/`retryDelay` for queries and by the mutation
helper for writes:

| Case | Retry? | Delay |
|---|---|---|
| Network error (offline, DNS, CORS failure) | GET yes; write only with an Idempotency-Key | backoff |
| `503 SERVICE_OVERLOADED`, `503 AUTH_REVOCATION_UNAVAILABLE`, `503 IDEMPOTENCY_UNAVAILABLE`, `409 TRANSACTION_CONFLICT` | GET yes; write only with an Idempotency-Key | `Retry-After` if present, else backoff |
| `409 IDEMPOTENCY_IN_FLIGHT` | yes, same key (also seen right after a 4xx: the key release is async) | ~1 s, then backoff |
| `429 RATE_LIMIT_EXCEEDED` | **no automatic retry**; surface it | the UI may offer "retry" after `Retry-After` |
| Any other 4xx | never | — |

Backoff: full jitter, `random(0, min(8000, 500 * 2 ** attempt))` ms, at most 3 attempts. While
retrying, show "busy, retrying…" in place, not an error page.

## Idempotent creates

```ts
// one key per user action, kept across retries of that action
const keyRef = useRef<string>();
const create = useMutation({
  mutationFn: (body: NewTask) => {
    keyRef.current ??= crypto.randomUUID();
    return api.POST("/api/v1/tasks", { body, headers: { "Idempotency-Key": keyRef.current } });
  },
  onSuccess: () => { keyRef.current = undefined; },
  onError: (p: ApiProblem) => {
    // a 4xx releases the key server-side; keep it if the user just fixes and resubmits,
    // but a changed payload must not reuse a key that already succeeded
    if (p.code === "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH") keyRef.current = undefined;
  },
});
```

## Optimistic concurrency (tasks)

1. Keep `version` from the task response (or parse the `ETag`, `"v12"` → 12).
2. Send `If-Match: "v<version>"` on `PATCH`.
3. On `412 PRECONDITION_FAILED` or `409 TASK_CONCURRENCY_CONFLICT`: refetch the task, show the
   conflict UI with the server's values beside the user's edits, let the user pick, then
   resend with the new version.
4. Optimistic cache updates roll back on any error (`onMutate` snapshot → `onError` restore).

## Query keys

```ts
export const qk = {
  me: () => ["me"] as const,
  workspaces: () => ["workspaces"] as const,
  w: (tenantId: string) => ["w", tenantId] as const,
  projects: (tenantId: string, filters?: object) => ["w", tenantId, "projects", filters] as const,
  tasks: (tenantId: string, filters?: object) => ["w", tenantId, "tasks", filters] as const,
  task: (tenantId: string, taskId: string) => ["w", tenantId, "task", taskId] as const,
};
```

- Leaving a workspace (switch, `TENANT_ACCESS_DENIED`): `queryClient.removeQueries({ queryKey: qk.w(oldId) })`.
- After `INSUFFICIENT_PERMISSIONS`: invalidate the membership/role query.
- Filters, sort and cursor state live in the URL (TanStack Router search params) and flow into
  the key.

## Pagination

List endpoints take `?cursor=&limit=` and return `{ items, pageInfo }`; default page size 20,
max 100. Use `useInfiniteQuery` with `getNextPageParam` reading the next cursor from
`pageInfo` (check the generated type for the exact field names). Never fabricate or decode
cursors: they are opaque.
