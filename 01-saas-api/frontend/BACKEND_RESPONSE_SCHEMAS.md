# Backend: documenting response bodies in the OpenAPI spec

A guide for PJ to type into `01-saas-api/backend/`. Claude writes no backend code (PROJECT-CONTEXT
rule 1); every snippet here is for you to type, run and test.

## Why this matters

The spec is the contract between the API and the frontend. `openapi-typescript` turns it into
TypeScript, so when the backend renames a field the frontend build breaks before a user sees
`undefined`. Today the contract is half written. `op()` in `src/docs/openapi.ts` records each
success as a description only:

```ts
const responses: RouteConfig["responses"] = {
  [o.success[0]]: { description: o.success[1] },   // no content schema
};
```

All 69 success responses have no body schema: requests, parameters and errors are typed,
responses are not. In the generated client `data` is `undefined` on every call, so each screen
would have to guess the shape. Stripe, GitHub and Linear publish response schemas for exactly
this reason: SDKs and clients are generated from them.

The fix has three parts:
1. `op()` takes an optional `response` zod schema and wraps it in the `{ status, data }`
   envelope every controller already uses.
2. Each module gets **wire schemas**: what the JSON looks like (dates are ISO strings, not
   `Date`). They sit next to the existing TypeScript response interfaces.
3. **Contract tests**: the integration tests parse real responses with those schemas, so the
   spec can't drift from what the controllers actually send.

Do it in batches, each one just before the frontend module that needs it. Batch 1 is below;
Claude writes the snippets for each later batch when its module comes up.

## Step 1: `response` in `op()` (src/docs/openapi.ts)

Add one field to `Op`:

```ts
interface Op {
  // ...existing fields...
  success: [code: 200 | 201 | 204 | 302, description: string];
  /** Shape of `data` in the { status: "success", data } envelope. */
  response?: ZodTypeAny;
  errors?: Record<number, string>;
}
```

Add the envelope helper above `op()`:

```ts
/** Every JSON success body: { status: "success", data: <payload> }. */
function envelope(data: ZodTypeAny) {
  return z.object({ status: z.literal("success"), data });
}
```

And use it where `responses` is built:

```ts
const responses: RouteConfig["responses"] = {
  [o.success[0]]: o.response
    ? {
        description: o.success[1],
        content: { "application/json": { schema: envelope(o.response) } },
      }
    : { description: o.success[1] },
};
```

Routes without `response` keep working exactly as before, so you can add schemas one route at
a time.

## Step 2: shared wire types (new file: src/lib/wire.ts)

JSON has no dates. `res.json()` turns a `Date` into an ISO 8601 string, so the wire schema says
string:

```ts
import { z } from "zod";

/** A Date after res.json(): "2026-12-12T10:00:00.000Z". */
export const isoDateTime = z.string().datetime().openapi({ example: "2026-12-12T10:00:00.000Z" });
```

`.openapi()` is available because `openapi.ts` calls `extendZodWithOpenApi(z)` at import
time. If the test runner loads `wire.ts` before `openapi.ts`, call `extendZodWithOpenApi(z)` at
the top of `wire.ts` too (calling it twice is harmless).

## Step 3: batch 1 schemas (needed by frontend M3 and M4)

### Auth (src/modules/auth/auth.schemas.ts)

Next to `interface UserResponse`:

```ts
import { isoDateTime } from "../../lib/wire";

/** toUserResponse() on the wire. */
export const userResponseSchema = z
  .object({
    id: z.string().uuid(),
    email: z.string().email(),
    fullName: z.string(),
    isVerified: z.boolean(),
    createdAt: isoDateTime,
  })
  .openapi("AuthUser");

/** signup, login (no MFA) and MFA verify. */
export const authSessionResponseSchema = z
  .object({ user: userResponseSchema, accessToken: z.string() })
  .openapi("AuthSession");

/** login when the account has 2FA: finish with POST /auth/mfa/verify. */
export const mfaChallengeResponseSchema = z
  .object({ mfaRequired: z.literal(true), mfaToken: z.string() })
  .openapi("MfaChallenge");

export const loginResponseSchema = z.union([authSessionResponseSchema, mfaChallengeResponseSchema]);

export const refreshResponseSchema = z
  .object({ accessToken: z.string() })
  .openapi("AccessToken");
```

`.openapi("Name")` registers a named component, so the generated frontend types get
`components["schemas"]["AuthUser"]` instead of anonymous inline copies.

### Profile (src/modules/users/user.schema.ts)

```ts
import { isoDateTime } from "../../lib/wire";

/** toUserProfileResponse() on the wire. */
export const userProfileResponseSchema = z
  .object({
    id: z.string().uuid(),
    email: z.string().email(),
    fullName: z.string(),
    isVerified: z.boolean(),
    timezone: z.string(),
    locale: z.string(),
    avatarUrl: z.string().nullable(),
    createdAt: isoDateTime,
  })
  .openapi("UserProfile");
```

### Workspaces: fix the casing first (src/modules/tenants/)

`GET /tenants` returns raw database rows, so the JSON is snake_case (`avatar_url`,
`enforce_2fa`, `deleted_at`, `created_at`) while auth and users return camelCase. Documenting it
as it is would lock that inconsistency into the public contract. No client reads these fields
yet (the integration tests only use `id` and `role`), so this is the cheapest moment to fix it.

A mapper, in the same style as `toUserResponse()` (e.g. in `tenant.service.ts`):

```ts
export interface WorkspaceResponse {
  id: string;
  name: string;
  slug: string;
  avatarUrl: string | null;
  enforce2fa: boolean;
  ssoRequired: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export function toWorkspaceResponse(record: TenantRecord): WorkspaceResponse {
  return {
    id: record.id,
    name: record.name,
    slug: record.slug,
    avatarUrl: record.avatar_url,
    enforce2fa: record.enforce_2fa,
    ssoRequired: record.sso_required,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}
```

`deleted_at` is left out on purpose: the queries already filter `deleted_at IS NULL`, so it is
always null in these responses. Keep mapping out internal columns this way.

`listWorkspaces` then returns `records.map((r) => ({ ...toWorkspaceResponse(r), role: r.role }))`.
Do the same in create, get and update when their batch comes (`getSummary` adds `memberCount`
and `projectCount`).

The wire schema (`tenant.schema.ts`):

```ts
import { isoDateTime } from "../../lib/wire";

export const workspaceResponseSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
    slug: z.string(),
    avatarUrl: z.string().nullable(),
    enforce2fa: z.boolean(),
    ssoRequired: z.boolean(),
    createdAt: isoDateTime,
    updatedAt: isoDateTime,
  })
  .openapi("Workspace");

export const workspaceWithRoleSchema = workspaceResponseSchema
  .extend({ role: z.enum(["OWNER", "ADMIN", "MEMBER", "VIEWER"]) })
  .openapi("WorkspaceWithRole");
```

If `TenantRole` already has a zod enum, reuse it instead of repeating the values.

### Wire them into the routes (src/docs/openapi.ts)

| Route | `response` |
|---|---|
| `POST /auth/signup` | `authSessionResponseSchema` |
| `POST /auth/login` | `loginResponseSchema` |
| `POST /auth/refresh` | `refreshResponseSchema` |
| `POST /auth/mfa/verify` | `authSessionResponseSchema` |
| `GET /users/me`, `PATCH /users/me` | `z.object({ user: userProfileResponseSchema })` |
| `GET /tenants` | `z.object({ tenants: z.array(workspaceWithRoleSchema) })` |

For example:

```ts
op({
  method: "get",
  path: `${V1}/users/me`,
  // ...
  success: [200, "Profile"],
  response: z.object({ user: userProfileResponseSchema }),
});
```

## Step 4: contract tests

A schema nobody checks drifts. The integration tests already call the real routes against
real Postgres; parse their bodies with the same schemas. A small helper in a new folder
(`tests/helpers/contract.ts`):

```ts
import { z, type ZodTypeAny } from "zod";

/** Fails the test if the body isn't what the spec says. strict(): no undocumented fields. */
export function expectContract(schema: ZodTypeAny, body: unknown) {
  const envelope = z.object({ status: z.literal("success"), data: schema }).strict();
  const result = envelope.safeParse(body);
  if (!result.success) {
    throw new Error(`Response doesn't match the spec:\n${result.error.message}`);
  }
}
```

Then one line in the existing tests, right after the status assertion:

```ts
expect(res.status).toBe(200);
expectContract(z.object({ user: userProfileResponseSchema }), res.body);
```

`.strict()` here covers only the envelope. To catch an extra field inside `user`, apply
`.strict()` to the object schemas themselves in the test, or add it to the wire schemas once
you're confident they're complete.

One contract assertion per route in the batch is enough: signup, login (both branches),
refresh, MFA verify, `GET`/`PATCH /users/me`, `GET /tenants`.

## Step 5: check it end to end

1. `npm test` in the backend: the contract tests pass.
2. `curl -s localhost:4000/openapi.json | jq '.components.schemas | keys'` lists `AuthUser`,
   `AuthSession`, `MfaChallenge`, `AccessToken`, `UserProfile`, `Workspace`,
   `WorkspaceWithRole`.
3. Tell Claude: it runs `npm run gen:api` in the frontend, commits nothing, and replaces the
   hand-written token check in `src/lib/api/session.ts` with the generated type.

## Later batches

| Batch | Routes | Needed by |
|---|---|---|
| 2 | invitations (preview, accept), resend verification, forgot/reset password | M4, M6 |
| 3 | tenants create/get/update, members, invitations list | M5, M11 |
| 4 | projects (list, get, create, update, members) | M7 |
| 5 | tasks (list, get, create, update, activity, relations), custom fields | M8, M9, M10 |
| 6 | PATs, webhooks, deliveries, trash, export, sessions, security events | M12 to M15 |

List responses also need a shared page wrapper (`{ items, pageInfo }`); it arrives with
batch 4, the first paginated list the frontend uses.
