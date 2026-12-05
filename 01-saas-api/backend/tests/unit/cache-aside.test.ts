import { beforeEach, describe, expect, it, vi } from "vitest";

const { store, mockRedis } = vi.hoisted(() => {
  const store = new Map<string, { value: string; ttl: number }>();
  const mockRedis = {
    get: vi.fn(async (key: string) => store.get(key)?.value ?? null),
    set: vi.fn(async (key: string, value: string, _ex: string, ttl: number) => {
      store.set(key, { value, ttl });
      return "OK";
    }),
    del: vi.fn(async (key: string) => {
      return store.delete(key) ? 1 : 0;
    }),
    // Minimal emulation of the two Lua scripts in src/lib/cache.ts.
    eval: vi.fn(
      async (script: string, _n: number, key: string, genKey: string, ...args: string[]) => {
        if (script.includes("INCR")) {
          const next = String(Number(store.get(genKey)?.value ?? "0") + 1);
          store.set(genKey, { value: next, ttl: Number(args[0]) });
          return store.delete(key) ? 1 : 0;
        }
        const [expected, value, ttl] = args as [string, string, string];
        if ((store.get(genKey)?.value ?? "0") !== expected) return 0;
        store.set(key, { value, ttl: Number(ttl) });
        return 1;
      },
    ),
  };
  return { store, mockRedis };
});

vi.mock("../../src/config/redis", () => ({
  redis: mockRedis,
}));

vi.mock("../../src/config/logger", () => ({
  logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { cacheAside, invalidateCache } from "../../src/lib/cache";

describe("0.21 Read-Through Cache-Aside Utility", () => {
  beforeEach(() => {
    store.clear();
    vi.clearAllMocks();
  });

  it("caches positive results and skips loader on subsequent reads", async () => {
    const loader = vi.fn(async () => ({ role: "MEMBER" }));

    const first = await cacheAside({
      key: "cache:tenant_member:t1:u1",
      ttlSeconds: 60,
      jitterSeconds: 10,
      loader,
    });
    const second = await cacheAside({
      key: "cache:tenant_member:t1:u1",
      ttlSeconds: 60,
      jitterSeconds: 10,
      loader,
    });

    expect(first).toEqual({ role: "MEMBER" });
    expect(second).toEqual({ role: "MEMBER" });
    expect(loader).toHaveBeenCalledTimes(1);
    const entry = store.get("cache:tenant_member:t1:u1");
    expect(entry?.ttl).toBeGreaterThanOrEqual(60);
    expect(entry?.ttl).toBeLessThanOrEqual(70);
  });

  it("coalesces concurrent misses on the same key (single-flight stampede protection)", async () => {
    const loader = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 40));
      return "ADMIN";
    });

    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        cacheAside({
          key: "cache:tenant_member:t1:u2",
          ttlSeconds: 60,
          loader,
        }),
      ),
    );

    expect(results).toHaveLength(20);
    expect(results.every((r: unknown) => r === "ADMIN")).toBe(true);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("negative-caches null results with short TTL and reloads after invalidation", async () => {
    let exists = false;
    const loader = vi.fn(async () => (exists ? "MEMBER" : null));

    expect(
      await cacheAside({
        key: "cache:tenant_member:t1:u3",
        ttlSeconds: 60,
        negativeTtlSeconds: 15,
        loader,
      }),
    ).toBeNull();

    // Subsequent miss hits negative cache instead of loader
    expect(
      await cacheAside({
        key: "cache:tenant_member:t1:u3",
        ttlSeconds: 60,
        negativeTtlSeconds: 15,
        loader,
      }),
    ).toBeNull();
    expect(loader).toHaveBeenCalledTimes(1);
    expect(store.get("cache:tenant_member:t1:u3")?.ttl).toBe(15);

    // Explicit invalidation clears negative entry
    exists = true;
    await invalidateCache("cache:tenant_member:t1:u3");
    expect(
      await cacheAside({
        key: "cache:tenant_member:t1:u3",
        ttlSeconds: 60,
        negativeTtlSeconds: 15,
        loader,
      }),
    ).toBe("MEMBER");
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("fails open to loader when Redis throws", async () => {
    mockRedis.get.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    const loader = vi.fn(async () => "OWNER");

    const result = await cacheAside({
      key: "cache:tenant_member:t1:u4",
      ttlSeconds: 60,
      loader,
    });

    expect(result).toBe("OWNER");
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("does not re-cache a stale value when invalidated during the load", async () => {
    let role = "ADMIN";
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const loader = vi.fn(async () => {
      const snapshot = role; // loader reads the OLD row...
      await gate;
      return snapshot;
    });

    const pending = cacheAside({ key: "cache:tenant_member:t1:u5", ttlSeconds: 60, loader });
    await new Promise((r) => setTimeout(r, 5));
    role = "VIEWER"; // ...an admin demotes the user and invalidates meanwhile
    await invalidateCache("cache:tenant_member:t1:u5");
    release();

    expect(await pending).toBe("ADMIN");
    expect(store.has("cache:tenant_member:t1:u5")).toBe(false);
    expect(await cacheAside({ key: "cache:tenant_member:t1:u5", ttlSeconds: 60, loader })).toBe(
      "VIEWER",
    );
  });
});
