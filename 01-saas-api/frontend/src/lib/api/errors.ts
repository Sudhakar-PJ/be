// What the app does about a problem that reached a screen. Session codes (refresh, sign-out)
// never get here: the client middleware and the session handle them. Branch on `code` only.

import type { ApiProblem } from "./problem";

export type ProblemAction =
  /** The workspace's security policy blocks this session: show the matching screen. */
  | { kind: "workspace-policy"; requires: "mfa-setup" | "mfa" | "sso" | "sso-domain" }
  /** No longer a member: drop the workspace from the switcher, move to another. */
  | { kind: "workspace-lost" }
  /** Re-enter the password (or SSO) within 10 minutes, then retry. */
  | { kind: "reauth" }
  /** Role too low (it may have just changed): say so, refetch the membership. */
  | { kind: "not-allowed" }
  /** Don't retry automatically; the user may retry after this many seconds. */
  | { kind: "rate-limited"; retryAfterSeconds: number | undefined }
  /** Transient: "busy, retrying…" while the retry policy works. */
  | { kind: "busy" }
  /** Someone changed it first: refetch and show the conflict. */
  | { kind: "version-conflict" }
  /** Map `errors[]` onto the form fields. */
  | { kind: "validation" }
  /** Not found, or a PRIVATE project the user can't see (the API answers 404 for both). */
  | { kind: "not-found" }
  /** The client sent something it never should: report with the correlation ID. */
  | { kind: "client-bug" }
  /** Anything else: a toast with the title, the detail and the correlation ID. */
  | { kind: "other" };

const BUSY = new Set([
  "NETWORK_ERROR",
  "SERVICE_OVERLOADED",
  "AUTH_REVOCATION_UNAVAILABLE",
  "IDEMPOTENCY_UNAVAILABLE",
  "IDEMPOTENCY_IN_FLIGHT",
  "TRANSACTION_CONFLICT",
  "DEADLOCK_DETECTED",
]);

const CLIENT_BUG = new Set([
  "MISSING_TENANT_HEADER",
  "INVALID_TENANT_ID",
  "TENANT_CONTEXT_REQUIRED",
  "MISSING_IDEMPOTENCY_KEY",
  "MISSING_CONCURRENCY_VERSION",
]);

const POLICY = {
  MFA_SETUP_REQUIRED: "mfa-setup",
  MFA_REQUIRED: "mfa",
  SSO_REQUIRED: "sso",
  SSO_DOMAIN_NOT_ALLOWED: "sso-domain",
} as const;

function isPolicyCode(code: string): code is keyof typeof POLICY {
  return Object.hasOwn(POLICY, code);
}

export function classifyProblem(problem: ApiProblem): ProblemAction {
  const { code } = problem;
  if (isPolicyCode(code)) return { kind: "workspace-policy", requires: POLICY[code] };
  if (code === "TENANT_ACCESS_DENIED") return { kind: "workspace-lost" };
  if (code === "REAUTH_REQUIRED") return { kind: "reauth" };
  if (code === "INSUFFICIENT_PERMISSIONS") return { kind: "not-allowed" };
  if (code === "RATE_LIMIT_EXCEEDED") {
    return { kind: "rate-limited", retryAfterSeconds: problem.retryAfterSeconds };
  }
  if (BUSY.has(code)) return { kind: "busy" };
  if (code === "TASK_CONCURRENCY_CONFLICT" || code === "PRECONDITION_FAILED") {
    return { kind: "version-conflict" };
  }
  if (code === "VALIDATION_ERROR") return { kind: "validation" };
  if (problem.status === 404) return { kind: "not-found" };
  if (CLIENT_BUG.has(code)) return { kind: "client-bug" };
  return { kind: "other" };
}
