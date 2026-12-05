import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRedis, mockEnv } = vi.hoisted(() => ({
  mockRedis: { setex: vi.fn(async () => "OK") },
  mockEnv: { JWT_ACCESS_EXPIRES_IN: "15m" },
}));

vi.mock("../../src/config/redis", () => ({ redis: mockRedis }));
vi.mock("../../src/config/env", () => ({ env: mockEnv }));

import {
  accessTokenTtlSeconds,
  parseDurationSeconds,
  revokeAllAccessTokensForUser,
  userRevokedBeforeKey,
} from "../../src/lib/revocation";

describe("access-token revocation helper", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEnv.JWT_ACCESS_EXPIRES_IN = "15m";
  });

  it("parses jsonwebtoken-style durations", () => {
    expect(parseDurationSeconds("900", 1)).toBe(900);
    expect(parseDurationSeconds("15m", 1)).toBe(900);
    expect(parseDurationSeconds("1h", 1)).toBe(3600);
    expect(parseDurationSeconds("7d", 1)).toBe(604800);
    expect(parseDurationSeconds("30S", 1)).toBe(30);
    expect(parseDurationSeconds("soon", 42)).toBe(42);
  });

  it("keeps the revocation marker alive for the whole access-token lifetime", async () => {
    mockEnv.JWT_ACCESS_EXPIRES_IN = "1h";
    expect(accessTokenTtlSeconds()).toBe(3600);

    await revokeAllAccessTokensForUser("u1", 1_700_000_000_000);
    expect(mockRedis.setex).toHaveBeenCalledWith(
      userRevokedBeforeKey("u1"),
      3600 + 60,
      "1700000000000",
    );
  });

  it("defaults the cutoff to now", async () => {
    const before = Date.now();
    await revokeAllAccessTokensForUser("u2");
    const cutoff = Number((mockRedis.setex.mock.calls[0] as unknown[])[2]);
    expect(cutoff).toBeGreaterThanOrEqual(before);
    expect(cutoff).toBeLessThanOrEqual(Date.now());
  });
});
