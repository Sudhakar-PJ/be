import { type NextFunction, type Request, type Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockPool, mockRedis } = vi.hoisted(() => ({
  mockPool: { waitingCount: 0, query: vi.fn(async () => ({ rows: [] })) },
  mockRedis: { ping: vi.fn(async () => "PONG") },
}));

vi.mock("../../src/config/database", () => ({ pool: mockPool }));
vi.mock("../../src/config/redis", () => ({ redis: mockRedis }));
vi.mock("../../src/config/env", () => ({
  env: { DATABASE_POOL_MAX_WAITING: 100, READINESS_REQUIRE_DEPENDENCIES: false },
}));
vi.mock("../../src/config/logger", () => ({ logger: { error: vi.fn() } }));
vi.mock("../../src/metrics/database.metrics", () => ({ dbLoadShedTotal: { inc: vi.fn() } }));

import { ApiError } from "../../src/lib/apiError";
import { createLoadShedder } from "../../src/middleware/load-shedding";
import { HealthService } from "../../src/modules/health/health.service";

function run(waitingCount: number, path = "/projects") {
  const res = { setHeader: vi.fn() } as unknown as Response;
  const next = vi.fn() as unknown as NextFunction & ReturnType<typeof vi.fn>;
  createLoadShedder({ waitingCount }, 10)({ path } as Request, res, next);
  return { res, next };
}

describe("load shedding", () => {
  it("passes requests through while the connection queue is short", () => {
    const { next } = run(3);
    expect(next).toHaveBeenCalledWith();
  });

  it("answers 503 SERVICE_OVERLOADED with Retry-After once the queue is full", () => {
    const { res, next } = run(10);
    const err = next.mock.calls[0]![0] as ApiError;
    expect(err.statusCode).toBe(503);
    expect(err.code).toBe("SERVICE_OVERLOADED");
    expect(res.setHeader).toHaveBeenCalledWith("Retry-After", "1");
  });

  it("never sheds health and readiness probes", () => {
    expect(run(999, "/health").next).toHaveBeenCalledWith();
    expect(run(999, "/ready").next).toHaveBeenCalledWith();
  });
});

describe("readiness gating", () => {
  beforeEach(() => {
    mockPool.query.mockResolvedValue({ rows: [] });
    mockRedis.ping.mockResolvedValue("PONG");
  });

  it("stays ready (but reports it) when a shared dependency is down", async () => {
    mockRedis.ping.mockRejectedValue(new Error("redis down"));
    const result = await new HealthService(false).checkReadiness();
    expect(result.status).toBe("ready");
    expect(result.checks.redis).toBe("disconnected");
    expect(result.reason).toBeUndefined();
    expect(typeof result.eventLoopLagMs).toBe("number");
  });

  it("fails on dependency outages when strict mode is enabled", async () => {
    mockPool.query.mockRejectedValue(new Error("db down"));
    const result = await new HealthService(true).checkReadiness();
    expect(result.status).toBe("unhealthy");
    expect(result.checks.database).toBe("disconnected");
    expect(result.reason).toBe("dependency_unavailable");
  });

  it("says why it failed when the event loop is saturated, with the measured lag", async () => {
    // Block the loop inside a microtask that runs before the lag probe's setImmediate.
    mockRedis.ping.mockImplementation(() =>
      Promise.resolve().then(() => {
        const until = Date.now() + 1100;
        while (Date.now() < until) {
          /* busy */
        }
        return "PONG";
      }),
    );
    const result = await new HealthService(false).checkReadiness();
    expect(result.status).toBe("unhealthy");
    expect(result.reason).toBe("event_loop_saturated");
    expect(result.eventLoopLagMs).toBeGreaterThan(1000);
    expect(result.checks.database).toBe("connected");
  });

  it("always fails while shutting down", async () => {
    const health = new HealthService(false);
    health.setShuttingDown(true);
    const result = await health.checkReadiness();
    expect(result.status).toBe("unhealthy");
    expect(result.reason).toBe("shutting_down");
  });
});
