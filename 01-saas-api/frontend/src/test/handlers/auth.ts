import { http, HttpResponse } from "msw";

import type { UserProfile } from "@/lib/api/responses";

import { problem } from "../fixtures/problem";
import { authUser, userProfile } from "../fixtures/user";

/** The refresh response in the backend's wire format: { status, data: { accessToken } }. */
export function tokenResponse(accessToken: string) {
  return HttpResponse.json({ status: "success", data: { accessToken } });
}

/** Refresh succeeds with `next()` and counts calls. */
export function refreshHandler(next: () => string) {
  const calls = { count: 0 };
  const handler = http.post("*/api/v1/auth/refresh", () => {
    calls.count += 1;
    return tokenResponse(next());
  });
  return { handler, calls };
}

/** Refresh fails with a problem code. */
export function refreshFails(status: number, code: string, headers?: Record<string, string>) {
  return http.post("*/api/v1/auth/refresh", () =>
    problem(status, code, headers ? { headers } : {}),
  );
}

/** GET /users/me answers with this profile. */
export function meHandler(profile: UserProfile = userProfile()) {
  return http.get("*/api/v1/users/me", () =>
    HttpResponse.json({ status: "success", data: { user: profile } }),
  );
}

/** A signup, login or MFA-verify success: `{ status, data: { user, accessToken } }`. */
export function sessionResponse(accessToken: string, status = 200) {
  return HttpResponse.json(
    { status: "success", data: { user: authUser(), accessToken } },
    { status },
  );
}

/** GET /tenants answers with these rows (none: a user with no workspace yet). */
export function workspacesHandler(rows: object[] = []) {
  return http.get("*/api/v1/tenants", () =>
    HttpResponse.json({ status: "success", data: { tenants: rows } }),
  );
}

/**
 * GET /auth/oidc (the SSO providers the sign-in and sign-up pages offer). The test server
 * answers with none by default, since every public page asks; override to show buttons.
 */
export function ssoProvidersHandler(providers: string[] = []) {
  return http.get("*/api/v1/auth/oidc", () =>
    HttpResponse.json({ status: "success", data: { providers } }),
  );
}
