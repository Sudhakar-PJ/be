import { type Request } from "express";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/config/redis", () => ({ redis: {} }));
vi.mock("../../src/config/logger", () => ({ logger: { warn: vi.fn() } }));
vi.mock("../../src/metrics/redis.metrics", () => ({ rateLimitHitsTotal: { inc: vi.fn() } }));

import {
  refreshTokenKeyGenerator,
  skipSessionLimiterWithoutToken,
} from "../../src/middleware/rate-limiter";

function fakeReq(parts: { cookies?: object; body?: object; ip?: string }): Request {
  return { ip: "203.0.113.9", socket: {}, ...parts } as unknown as Request;
}

describe("refresh/logout rate-limit key", () => {
  it("gives each session its own bucket even behind one shared IP", () => {
    const a = refreshTokenKeyGenerator(fakeReq({ cookies: { refreshToken: "token-a" } }));
    const b = refreshTokenKeyGenerator(fakeReq({ cookies: { refreshToken: "token-b" } }));
    expect(a).not.toBe(b);
    expect(a).toMatch(/^rt:[0-9a-f]{32}$/);
  });

  it("never puts the raw refresh token into the Redis key", () => {
    const key = refreshTokenKeyGenerator(fakeReq({ cookies: { refreshToken: "raw-secret" } }));
    expect(key).not.toContain("raw-secret");
  });

  it("accepts a body token and falls back to IP when there is none", () => {
    expect(refreshTokenKeyGenerator(fakeReq({ body: { refreshToken: "t" } }))).toMatch(/^rt:/);
    expect(refreshTokenKeyGenerator(fakeReq({}))).toBe("ip:203.0.113.9");
  });

  it("leaves token-less requests to the per-IP limiter instead of a 10/min IP bucket", () => {
    expect(skipSessionLimiterWithoutToken(fakeReq({}))).toBe(true);
    expect(skipSessionLimiterWithoutToken(fakeReq({ cookies: { refreshToken: "" } }))).toBe(true);
    expect(skipSessionLimiterWithoutToken(fakeReq({ cookies: { refreshToken: "t" } }))).toBe(false);
    expect(skipSessionLimiterWithoutToken(fakeReq({ body: { refreshToken: "t" } }))).toBe(false);
  });
});
