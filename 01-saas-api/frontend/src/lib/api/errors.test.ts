import { describe, expect, it } from "vitest";

import { classifyProblem } from "./errors";
import { ApiProblem } from "./problem";

const p = (status: number, code: string, retryAfterSeconds?: number) =>
  new ApiProblem({ status, code, title: code, retryAfterSeconds });

describe("classifyProblem", () => {
  it.each([
    [403, "MFA_SETUP_REQUIRED", { kind: "workspace-policy", requires: "mfa-setup" }],
    [403, "MFA_REQUIRED", { kind: "workspace-policy", requires: "mfa" }],
    [403, "SSO_REQUIRED", { kind: "workspace-policy", requires: "sso" }],
    [403, "SSO_DOMAIN_NOT_ALLOWED", { kind: "workspace-policy", requires: "sso-domain" }],
    [403, "TENANT_ACCESS_DENIED", { kind: "workspace-lost" }],
    [403, "REAUTH_REQUIRED", { kind: "reauth" }],
    [403, "INSUFFICIENT_PERMISSIONS", { kind: "not-allowed" }],
    [503, "SERVICE_OVERLOADED", { kind: "busy" }],
    [503, "AUTH_REVOCATION_UNAVAILABLE", { kind: "busy" }],
    [409, "IDEMPOTENCY_IN_FLIGHT", { kind: "busy" }],
    [0, "NETWORK_ERROR", { kind: "busy" }],
    [409, "TASK_CONCURRENCY_CONFLICT", { kind: "version-conflict" }],
    [412, "PRECONDITION_FAILED", { kind: "version-conflict" }],
    [422, "VALIDATION_ERROR", { kind: "validation" }],
    [404, "NOT_FOUND", { kind: "not-found" }],
    [400, "MISSING_TENANT_HEADER", { kind: "client-bug" }],
    [400, "MISSING_IDEMPOTENCY_KEY", { kind: "client-bug" }],
    [409, "RESOURCE_CONFLICT", { kind: "other" }],
    [500, "INTERNAL_SERVER_ERROR", { kind: "other" }],
    // Prototype keys must not be mistaken for policy codes.
    [400, "toString", { kind: "other" }],
  ])("%i %s", (status, code, expected) => {
    expect(classifyProblem(p(status, code))).toEqual(expected);
  });

  it("passes Retry-After through for 429", () => {
    expect(classifyProblem(p(429, "RATE_LIMIT_EXCEEDED", 30))).toEqual({
      kind: "rate-limited",
      retryAfterSeconds: 30,
    });
  });
});
