import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { problem } from "@/test/fixtures/problem";
import { server } from "@/test/server";

import { createApiClient, unwrap } from "./client";
import { createSession } from "./session";
import { isApiProblem, readRetryAfter, type ApiProblem } from "./problem";

const api = createApiClient({ session: createSession({ channelName: "p", lockName: "p" }) });

async function failure(): Promise<ApiProblem> {
  const error = await unwrap(api.GET("/api/v1/users/me")).catch((e: unknown) => e);
  if (!isApiProblem(error)) throw new Error("expected an ApiProblem");
  return error;
}

describe("unwrap", () => {
  it("returns the body of a 2xx", async () => {
    server.use(
      http.get("*/api/v1/users/me", () =>
        HttpResponse.json({ status: "success", data: { id: "u1" } }),
      ),
    );
    await expect(unwrap(api.GET("/api/v1/users/me"))).resolves.toEqual({
      status: "success",
      data: { id: "u1" },
    });
  });

  it("throws the problem body with code, correlation ID and field errors", async () => {
    server.use(
      http.get("*/api/v1/users/me", () =>
        problem(422, "VALIDATION_ERROR", {
          detail: "Request validation failed",
          errors: [{ field: "body.title", message: "Required" }],
        }),
      ),
    );
    const p = await failure();
    expect(p).toMatchObject({
      status: 422,
      code: "VALIDATION_ERROR",
      detail: "Request validation failed",
      correlationId: "0190c7e0-0000-7000-8000-000000000000",
      errors: [{ field: "body.title", message: "Required" }],
    });
    expect(p.extensions).toEqual({});
  });

  it("keeps extension members apart from the standard ones", async () => {
    server.use(
      http.get("*/api/v1/users/me", () =>
        problem(409, "POLICY_WOULD_LOCK_YOU_OUT", { detail: "Sign in with SSO", reason: "sso" }),
      ),
    );
    expect((await failure()).extensions).toEqual({ reason: "sso" });
  });

  it("reads Retry-After from the headers", async () => {
    server.use(
      http.get("*/api/v1/users/me", () =>
        problem(429, "RATE_LIMIT_EXCEEDED", { headers: { "Retry-After": "7" } }),
      ),
    );
    expect((await failure()).retryAfterSeconds).toBe(7);
  });

  it("turns a non-problem error page into UNEXPECTED_RESPONSE, keeping the header ID", async () => {
    server.use(
      http.get(
        "*/api/v1/users/me",
        () =>
          new HttpResponse("<html>Bad gateway</html>", {
            status: 502,
            headers: { "Content-Type": "text/html", "X-Correlation-ID": "abc-123" },
          }),
      ),
    );
    expect(await failure()).toMatchObject({
      status: 502,
      code: "UNEXPECTED_RESPONSE",
      correlationId: "abc-123",
    });
  });

  it("turns a rejected fetch into NETWORK_ERROR", async () => {
    server.use(http.get("*/api/v1/users/me", () => HttpResponse.error()));
    expect(await failure()).toMatchObject({ status: 0, code: "NETWORK_ERROR" });
  });
});

describe("readRetryAfter", () => {
  const now = Date.parse("2026-12-12T10:00:00Z");
  it.each([
    ["5", 5],
    ["0", 0],
    ["Sat, 12 Dec 2026 10:00:30 GMT", 30],
    ["Sat, 12 Dec 2026 09:59:00 GMT", 0],
    ["soon", undefined],
    ["", undefined],
  ])("%j → %j", (value, expected) => {
    expect(readRetryAfter(new Headers(value ? { "Retry-After": value } : {}), now)).toBe(expected);
  });
});
