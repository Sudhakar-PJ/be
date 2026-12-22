import createClient, { type Middleware } from "openapi-fetch";

import { API_BASE } from "./base";
import { isAbortError, isApiProblem, networkProblem, problemFromBody } from "./problem";
import type { paths } from "./schema";
import { session as appSession, type Session } from "./session";

/**
 * 401 codes that mean "this access token is no good": refresh, then retry once.
 * TOKEN_REVOKED is here too: an email change retires every access token of the account but
 * keeps the sessions, so a refresh brings the device back. When the session itself is gone
 * (password changed, signed out elsewhere, account erased), the refresh is refused and that
 * ends the session.
 */
const REFRESHABLE = new Set([
  "TOKEN_EXPIRED",
  "TOKEN_REVOKED",
  "INVALID_TOKEN", // also a rotated signing key
  "MISSING_TOKEN",
  "AUTH_REQUIRED",
  "UNAUTHORIZED",
]);

async function peekCode(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.clone().json();
    const code = (body as { code?: unknown } | null)?.code;
    return typeof code === "string" ? code : null;
  } catch {
    return null;
  }
}

/**
 * Bearer token on every call; on a 401 for an expired or invalid token, one shared refresh,
 * then the request is sent once more. The copy kept for that retry is taken after the call's
 * own headers are set, so it still carries X-Tenant-ID, Idempotency-Key and If-Match.
 */
function authMiddleware(session: Session): Middleware {
  const sent = new WeakMap<Request, { retry: Request; token: string }>();
  return {
    onRequest({ request }) {
      const token = session.getAccessToken();
      if (token) {
        request.headers.set("Authorization", `Bearer ${token}`);
        sent.set(request, { retry: request.clone(), token }); // body still unread here
      }
      return request;
    },
    async onResponse({ request, response }) {
      if (response.status !== 401) return response;
      const original = sent.get(request);
      // Sent without a token (login, signup): the caller handles its own 401.
      if (!original) return response;

      const code = await peekCode(response);
      // INVALID_CREDENTIALS (wrong password in re-auth), MFA_*: the caller's business.
      if (!code || !REFRESHABLE.has(code)) return response;

      const token = await session.refresh(original.token);
      if (!token) return response; // the refresh ended the session

      original.retry.headers.set("Authorization", `Bearer ${token}`);
      // Plain fetch: the retry can't trigger another refresh, so there is no loop.
      const second = await globalThis.fetch(original.retry);
      if (second.status === 401) {
        const secondCode = await peekCode(second);
        if (secondCode && REFRESHABLE.has(secondCode)) {
          session.endSession();
        }
      }
      return second;
    },
  };
}

export interface ApiClientOptions {
  session?: Session;
}

export function createApiClient(options: ApiClientOptions = {}) {
  const client = createClient<paths>({
    baseUrl: API_BASE,
    // The HttpOnly refresh cookie only travels with credentials.
    credentials: "include",
    // Look fetch up per call: openapi-fetch would otherwise keep the one that existed at
    // import time, so anything that wraps fetch later (MSW in tests) would be bypassed.
    fetch: (request) => globalThis.fetch(request),
  });
  client.use(authMiddleware(options.session ?? appSession));
  return client;
}

/** The typed API client. */
export const api = createApiClient();

interface CallResult<D> {
  data?: D;
  error?: unknown;
  response: Response;
}

// Workspace-scoped endpoints declare X-Tenant-ID as a required header in the spec, so the
// generated types make every such call pass it: params: { header: { "X-Tenant-ID": id } },
// with the id from the route's workspaceId (the same id that starts the query key).

/**
 * Awaits an api call and returns its data, or throws an ApiProblem: the problem body for a
 * non-2xx, NETWORK_ERROR when fetch rejected. Cancellations (AbortError) pass through.
 *
 *   const body = await unwrap(api.GET("/api/v1/projects"));
 */
export async function unwrap<D>(call: Promise<CallResult<D>>): Promise<D | undefined> {
  let result: CallResult<D>;
  try {
    result = await call;
  } catch (error) {
    if (isApiProblem(error) || isAbortError(error)) throw error;
    throw networkProblem(error);
  }
  if (!result.response.ok) throw problemFromBody(result.response, result.error);
  return result.data;
}
