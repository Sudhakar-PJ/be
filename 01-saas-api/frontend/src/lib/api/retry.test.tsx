import { useMutation, useQuery } from "@tanstack/react-query";
import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { createQueryClient } from "@/lib/query-client";
import { problem } from "@/test/fixtures/problem";
import { makeJwt } from "@/test/fixtures/jwt";
import { server } from "@/test/server";

import { createApiClient, unwrap } from "./client";
import { ApiProblem } from "./problem";
import { retryDelayMs, retryIdempotentWrite, retryRead } from "./retry";
import { createSession } from "./session";

const p = (status: number, code: string, retryAfterSeconds?: number) =>
  new ApiProblem({ status, code, title: code, retryAfterSeconds });

describe("retry policy", () => {
  it.each([
    ["NETWORK_ERROR", 0, true],
    ["SERVICE_OVERLOADED", 503, true],
    ["AUTH_REVOCATION_UNAVAILABLE", 503, true],
    ["TRANSACTION_CONFLICT", 409, true],
    ["DEADLOCK_DETECTED", 409, true],
    ["RATE_LIMIT_EXCEEDED", 429, false],
    ["VALIDATION_ERROR", 422, false],
    ["IDEMPOTENCY_IN_FLIGHT", 409, false], // reads never see it
    ["NOT_FOUND", 404, false],
  ])("reads: %s → %s", (code, status, expected) => {
    expect(retryRead(0, p(status, code))).toBe(expected);
  });

  it("stops after three retries", () => {
    expect(retryRead(2, p(503, "SERVICE_OVERLOADED"))).toBe(true);
    expect(retryRead(3, p(503, "SERVICE_OVERLOADED"))).toBe(false);
  });

  it("idempotent writes also wait out IDEMPOTENCY_IN_FLIGHT, but never a 4xx", () => {
    expect(retryIdempotentWrite(0, p(409, "IDEMPOTENCY_IN_FLIGHT"))).toBe(true);
    expect(retryIdempotentWrite(0, p(503, "SERVICE_OVERLOADED"))).toBe(true);
    expect(retryIdempotentWrite(0, p(422, "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH"))).toBe(false);
  });

  it("waits Retry-After (plus under 250 ms of jitter) when the server sent one", () => {
    const delay = retryDelayMs(0, p(503, "SERVICE_OVERLOADED", 1), () => 0.5);
    expect(delay).toBe(1125);
  });

  it("otherwise backs off with full jitter, capped at 8 s", () => {
    const top = () => 0.999;
    expect(retryDelayMs(0, p(0, "NETWORK_ERROR"), top)).toBeLessThan(500);
    expect(retryDelayMs(2, p(0, "NETWORK_ERROR"), top)).toBeLessThan(2000);
    expect(retryDelayMs(10, p(0, "NETWORK_ERROR"), top)).toBeLessThan(8000);
    expect(retryDelayMs(3, p(0, "NETWORK_ERROR"), () => 0)).toBe(0);
  });
});

describe("with the app's query client", () => {
  const session = createSession({ channelName: "r", lockName: "r" });
  const api = createApiClient({ session });
  session.setToken(makeJwt()); // queries run only while signed in

  function setup() {
    const queryClient = createQueryClient(session);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    return { queryClient, wrapper };
  }

  it("retries a GET through 503 SERVICE_OVERLOADED and shows the data", async () => {
    // Retry-After: 0 keeps each wait under the 250 ms jitter, so real timers stay fast.
    let calls = 0;
    server.use(
      http.get("*/api/v1/users/me", () => {
        calls += 1;
        return calls < 3
          ? problem(503, "SERVICE_OVERLOADED", { headers: { "Retry-After": "0" } })
          : HttpResponse.json({ status: "success", data: { id: "u1" } });
      }),
    );
    const { wrapper } = setup();
    const { result } = renderHook(
      () => useQuery({ queryKey: ["me"], queryFn: () => unwrap(api.GET("/api/v1/users/me")) }),
      { wrapper },
    );

    await waitFor(
      () => {
        expect(result.current.isSuccess).toBe(true);
      },
      { timeout: 3000 },
    );
    expect(calls).toBe(3);
  });

  it("doesn't retry 429: the error carries Retry-After for the UI", async () => {
    let calls = 0;
    server.use(
      http.get("*/api/v1/users/me", () => {
        calls += 1;
        return problem(429, "RATE_LIMIT_EXCEEDED", { headers: { "Retry-After": "5" } });
      }),
    );
    const { wrapper } = setup();
    const { result } = renderHook(
      () => useQuery({ queryKey: ["me"], queryFn: () => unwrap(api.GET("/api/v1/users/me")) }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.isError).toBe(true);
    });
    expect(calls).toBe(1);
    expect(result.current.error).toMatchObject({ retryAfterSeconds: 5 });
  });

  it("doesn't retry a write that has no Idempotency-Key", async () => {
    let calls = 0;
    server.use(
      http.post("*/api/v1/auth/logout", () => {
        calls += 1;
        return problem(503, "SERVICE_OVERLOADED");
      }),
    );
    const { wrapper } = setup();
    const { result } = renderHook(
      () => useMutation({ mutationFn: () => unwrap(api.POST("/api/v1/auth/logout")) }),
      { wrapper },
    );

    result.current.mutate();
    await waitFor(() => {
      expect(result.current.isError).toBe(true);
    });
    expect(calls).toBe(1);
  });
});
