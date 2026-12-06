import { beforeEach, describe, expect, it, vi } from "vitest";

const { repo, outbox, fakeClient } = vi.hoisted(() => ({
  repo: { getLatestForTenant: vi.fn(), findById: vi.fn(), insert: vi.fn() },
  outbox: { insert: vi.fn(), findPendingAuditIntentsBefore: vi.fn() },
  fakeClient: { query: vi.fn(async () => ({ rows: [] })) },
}));

vi.mock("../../src/config/database", () => ({
  withTenantTransaction: async (_tenantId: string, cb: (c: unknown) => Promise<unknown>) =>
    cb(fakeClient),
}));
vi.mock("../../src/config/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));
vi.mock("../../src/modules/audit/audit.repository", () => ({ auditRepository: repo }));
vi.mock("../../src/modules/outbox/outbox.repository", () => ({ outboxRepository: outbox }));

import { asyncLocalStorage } from "../../src/lib/context";
import {
  AUDIT_INTENT_MAX_ATTEMPTS,
  AuditService,
  GENESIS_HASH,
} from "../../src/modules/audit/audit.service";

const service = new AuditService();
const TENANT = "0192f0c1-7e0b-7c3a-9b1d-2e5f6a7b8c9d";

describe("audit chain sequencing and idempotency", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repo.insert.mockImplementation(async (_c: unknown, r: Record<string, unknown>) => ({ ...r }));
    repo.findById.mockResolvedValue(null);
    outbox.findPendingAuditIntentsBefore.mockResolvedValue([]);
    fakeClient.query.mockImplementation(async () => ({ rows: [] }));
  });

  it("starts a tenant's chain at seq 1 from the genesis hash", async () => {
    repo.getLatestForTenant.mockResolvedValue(null);
    await service.recordEvent({ tenantId: TENANT, action: "a", resourceType: "task" });
    const inserted = repo.insert.mock.calls[0]![1] as { seq: number; previousHash: string };
    expect(inserted.seq).toBe(1);
    expect(inserted.previousHash).toBe(GENESIS_HASH);
  });

  it("links to the highest-seq tip and takes tip.seq + 1 (BIGINT arrives as a string)", async () => {
    repo.getLatestForTenant.mockResolvedValue({ seq: "41", current_hash: "f".repeat(64) });
    await service.recordEvent({ tenantId: TENANT, action: "a", resourceType: "task" });
    const inserted = repo.insert.mock.calls[0]![1] as { seq: number; previousHash: string };
    expect(inserted.seq).toBe(42);
    expect(inserted.previousHash).toBe("f".repeat(64));
  });

  it("takes the tenant chain lock before reading the tip", async () => {
    repo.getLatestForTenant.mockResolvedValue(null);
    await service.recordEvent({ tenantId: TENANT, action: "a", resourceType: "task" });
    const sqls = fakeClient.query.mock.calls.map((c) => String((c as unknown[])[0]));
    // First the raised statement_timeout, then the lock, before anything reads the chain.
    expect(sqls[0]).toContain("statement_timeout");
    expect(sqls[1]).toContain("pg_advisory_xact_lock");
    expect(repo.getLatestForTenant).toHaveBeenCalled();
  });

  it("returns the existing entry when a relayed intent is retried with the same id", async () => {
    const existing = { id: "evt-1", seq: "7" };
    repo.findById.mockResolvedValue(existing);
    const result = await service.recordEvent({
      id: "evt-1",
      tenantId: TENANT,
      action: "a",
      resourceType: "task",
    });
    expect(result).toBe(existing);
    expect(repo.insert).not.toHaveBeenCalled();
  });

  it("uses the given id for new entries", async () => {
    repo.getLatestForTenant.mockResolvedValue(null);
    await service.recordEvent({ id: "evt-2", tenantId: TENANT, action: "a", resourceType: "x" });
    expect((repo.insert.mock.calls[0]![1] as { id: string }).id).toBe("evt-2");
  });

  it("records in the caller's transaction as an audit.record outbox intent", async () => {
    const txClient = { query: vi.fn() };
    await service.recordInTransaction(txClient as never, {
      tenantId: TENANT,
      actorId: "u1",
      action: "task.created",
      resourceType: "task",
      resourceId: "t1",
    });
    expect(outbox.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT,
        eventType: "audit.record",
        payload: expect.objectContaining({ action: "task.created", resourceId: "t1" }),
      }),
      txClient,
    );
    expect(repo.insert).not.toHaveBeenCalled();
  });

  it("captures the action time and a large retry budget on the outbox intent", async () => {
    const before = Date.now();
    await service.recordInTransaction({ query: vi.fn() } as never, {
      tenantId: TENANT,
      action: "task.deleted",
      resourceType: "task",
    });
    const arg = outbox.insert.mock.calls[0]![0] as {
      payload: { occurredAt: string };
      maxAttempts: number;
    };
    expect(new Date(arg.payload.occurredAt).getTime()).toBeGreaterThanOrEqual(before);
    expect(arg.maxAttempts).toBe(AUDIT_INTENT_MAX_ATTEMPTS);
  });

  it("stamps created_at with occurredAt, not the time the relay chains it", async () => {
    repo.getLatestForTenant.mockResolvedValue(null);
    await service.recordEvent({
      tenantId: TENANT,
      action: "a",
      resourceType: "task",
      occurredAt: "2026-01-01T10:00:00.000Z",
    });
    const inserted = repo.insert.mock.calls[0]![1] as { createdAt: Date };
    expect(inserted.createdAt.toISOString()).toBe("2026-01-01T10:00:00.000Z");
  });

  it("never stamps created_at earlier than the chain tip (keeps created_at in seq order)", async () => {
    repo.getLatestForTenant.mockResolvedValue({
      seq: "3",
      current_hash: "a".repeat(64),
      created_at: new Date("2026-01-01T10:00:05.000Z"),
    });
    await service.recordEvent({
      tenantId: TENANT,
      action: "a",
      resourceType: "task",
      occurredAt: "2026-01-01T10:00:01.000Z",
    });
    const inserted = repo.insert.mock.calls[0]![1] as { createdAt: Date };
    expect(inserted.createdAt.toISOString()).toBe("2026-01-01T10:00:05.000Z");
  });

  it("chains a tenant's earlier pending intents ahead of the relayed one", async () => {
    repo.getLatestForTenant.mockResolvedValue(null);
    outbox.findPendingAuditIntentsBefore.mockResolvedValue([
      { id: "evt-a", payload: { tenantId: TENANT, action: "project.created", resourceType: "p" } },
    ]);
    await service.recordEvent(
      { id: "evt-b", tenantId: TENANT, action: "project.updated", resourceType: "p" },
      { outboxEvent: { id: "evt-b", createdAt: new Date() } },
    );
    const ids = repo.insert.mock.calls.map((c) => (c[1] as { id: string }).id);
    expect(ids).toEqual(["evt-a", "evt-b"]);
  });

  it("skips an earlier intent that fails, without blocking the relayed one", async () => {
    repo.getLatestForTenant.mockResolvedValue(null);
    outbox.findPendingAuditIntentsBefore.mockResolvedValue([
      { id: "evt-bad", payload: { tenantId: TENANT, action: "x", resourceType: "p" } },
    ]);
    repo.insert.mockImplementation(async (_c: unknown, r: { id: string }) => {
      if (r.id === "evt-bad") throw new Error("bad payload");
      return { ...r };
    });
    const result = await service.recordEvent(
      { id: "evt-ok", tenantId: TENANT, action: "y", resourceType: "p" },
      { outboxEvent: { id: "evt-ok", createdAt: new Date() } },
    );
    expect((result as unknown as { id: string }).id).toBe("evt-ok");
    const sqls = fakeClient.query.mock.calls.map((c) => String((c as unknown[])[0]));
    expect(sqls).toContain("ROLLBACK TO SAVEPOINT audit_earlier_intent");
  });

  it("does not look for earlier intents on direct (non-relayed) writes", async () => {
    repo.getLatestForTenant.mockResolvedValue(null);
    await service.recordEvent({ tenantId: TENANT, action: "a", resourceType: "task" });
    expect(outbox.findPendingAuditIntentsBefore).not.toHaveBeenCalled();
  });

  it("fills actor type from the request context but never stores IP or user agent", async () => {
    await asyncLocalStorage.run(
      { correlationId: "c", authType: "PAT", ipAddress: "203.0.113.7", userAgent: "ci-bot/2" },
      () =>
        service.recordInTransaction({ query: vi.fn() } as never, {
          tenantId: TENANT,
          actorId: "u1",
          action: "project.created",
          resourceType: "project",
        }),
    );
    const payload = (outbox.insert.mock.calls[0]![0] as { payload: Record<string, unknown> })
      .payload;
    expect(payload).toMatchObject({
      actorType: "pat",
      ipAddress: null,
      userAgent: null,
    });
  });
});
