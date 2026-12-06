import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockPool, mockRedis, tenantCalls } = vi.hoisted(() => ({
  mockPool: { query: vi.fn() },
  mockRedis: { set: vi.fn(), eval: vi.fn(async (..._args: unknown[]) => 1) },
  tenantCalls: [] as Array<{ tenantId: string; sql: string }>,
}));

vi.mock("../../src/config/database", () => ({
  pool: mockPool,
  withTenantTransaction: async (
    tenantId: string,
    cb: (c: { query: (sql: string) => Promise<{ rowCount: number }> }) => Promise<unknown>,
  ) =>
    cb({
      query: async (sql: string) => {
        tenantCalls.push({ tenantId, sql });
        return { rowCount: 0 };
      },
    }),
}));
vi.mock("../../src/config/redis", () => ({ redis: mockRedis }));
vi.mock("../../src/config/logger", () => ({
  logger: { info: vi.fn(), debug: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));
vi.mock("../../src/metrics/database.metrics", () => ({
  retentionRowsDeletedTotal: { inc: vi.fn() },
}));

import { RetentionService } from "../../src/services/retention.service";

describe("retention job", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tenantCalls.length = 0;
  });

  it("does nothing when another replica holds the lock", async () => {
    mockRedis.set.mockResolvedValue(null);
    const ran = await new RetentionService().runOnce();
    expect(ran).toBe(false);
    expect(mockPool.query).not.toHaveBeenCalled();
  });

  it("keeps deleting a table in batches until a batch comes back short", async () => {
    mockRedis.set.mockResolvedValue("OK");
    let sessionBatches = 0;
    mockPool.query.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM tenants")) return { rows: [], rowCount: 0 };
      if (sql.includes("DELETE FROM sessions")) {
        sessionBatches++;
        return { rowCount: sessionBatches < 3 ? 5000 : 12 };
      }
      return { rowCount: 0 };
    });

    expect(await new RetentionService().runOnce()).toBe(true);
    expect(sessionBatches).toBe(3);
    // the lock is released with an owner check
    expect(mockRedis.eval).toHaveBeenCalled();
  });

  it("purges FORCE-RLS tables per tenant with that tenant's context", async () => {
    mockRedis.set.mockResolvedValue("OK");
    mockPool.query.mockImplementation(async (sql: string) =>
      sql.includes("FROM tenants")
        ? { rows: [{ id: "t1" }, { id: "t2" }], rowCount: 2 }
        : { rowCount: 0 },
    );

    await new RetentionService().runOnce();

    for (const tenantId of ["t1", "t2"]) {
      const sqls = tenantCalls.filter((c) => c.tenantId === tenantId).map((c) => c.sql);
      expect(sqls.some((s) => s.includes("DELETE FROM webhook_deliveries"))).toBe(true);
      expect(sqls.some((s) => s.includes("DELETE FROM tenant_invitations"))).toBe(true);
    }
    // never deletes tenant-scoped rows outside a tenant context
    const globalSql = mockPool.query.mock.calls.map((c) => String(c[0]));
    expect(globalSql.some((s) => s.includes("webhook_deliveries"))).toBe(false);
  });

  it("never purges FAILED audit intents (the only copy of an unchained audit entry)", async () => {
    mockRedis.set.mockResolvedValue("OK");
    mockPool.query.mockImplementation(async (sql: string) =>
      sql.includes("FROM tenants") ? { rows: [], rowCount: 0 } : { rowCount: 0 },
    );
    await new RetentionService().runOnce();
    const failedPurge = mockPool.query.mock.calls
      .map((c) => String(c[0]))
      .find((s) => s.includes("DELETE FROM outbox_events") && s.includes("'FAILED'"));
    expect(failedPurge).toContain("event_type <> 'audit.record'");
  });

  it("purges security events only through the narrow SECURITY DEFINER function", async () => {
    mockRedis.set.mockResolvedValue("OK");
    mockPool.query.mockImplementation(async (sql: string) =>
      sql.includes("FROM tenants") ? { rows: [], rowCount: 0 } : { rows: [{ n: 0 }], rowCount: 0 },
    );
    await new RetentionService().runOnce();
    const sqls = mockPool.query.mock.calls.map((c) => String(c[0]));
    expect(sqls.some((s) => s.includes("purge_security_events"))).toBe(true);
    expect(sqls.some((s) => s.includes("DELETE FROM security_events"))).toBe(false);
  });

  it("purges unknown-email failed sign-ins through their own short-retention function", async () => {
    mockRedis.set.mockResolvedValue("OK");
    mockPool.query.mockImplementation(async (sql: string) =>
      sql.includes("FROM tenants") ? { rows: [], rowCount: 0 } : { rows: [{ n: 0 }], rowCount: 0 },
    );
    await new RetentionService().runOnce();
    const call = mockPool.query.mock.calls.find((c) =>
      String(c[0]).includes("purge_unknown_email_login_failures"),
    );
    expect(call?.[1]).toEqual([30, 5000]);
  });

  it("renews the lock during a long run and stops once it has been lost", async () => {
    vi.useFakeTimers();
    try {
      mockRedis.set.mockResolvedValue("OK");
      // Renewal reports the lock is no longer ours.
      mockRedis.eval.mockImplementation(async (...args: unknown[]) =>
        String(args[0]).includes("EXPIRE") ? 0 : 1,
      );
      let sessionBatches = 0;
      mockPool.query.mockImplementation(async (sql: string) => {
        if (sql.includes("DELETE FROM sessions")) {
          sessionBatches++;
          // A slow batch: long enough for a renewal tick to fire.
          await vi.advanceTimersByTimeAsync(4 * 60 * 1000);
          return { rowCount: 5000 };
        }
        return { rows: [], rowCount: 0 };
      });

      const ran = await new RetentionService().runOnce();
      expect(ran).toBe(false);
      expect(sessionBatches).toBeLessThan(200);
      const scripts = mockRedis.eval.mock.calls.map((c) => String(c[0]));
      expect(scripts.some((s) => s.includes("EXPIRE"))).toBe(true);
      expect(scripts.some((s) => s.includes("DEL"))).toBe(true); // still released
    } finally {
      vi.useRealTimers();
      mockRedis.eval.mockImplementation(async () => 1);
    }
  });

  it("releases the lock even if a purge fails", async () => {
    mockRedis.set.mockResolvedValue("OK");
    mockPool.query.mockRejectedValue(new Error("db down"));
    await expect(new RetentionService().runOnce()).rejects.toThrow("db down");
    expect(mockRedis.eval).toHaveBeenCalled();
  });
});
