import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/config/database", () => ({
  withTenantTransaction: vi.fn(),
}));

vi.mock("../../src/config/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import {
  canonicalizeJson,
  computeAuditHash,
  GENESIS_HASH,
} from "../../src/modules/audit/audit.service";

describe("audit hash chain primitives", () => {
  it("canonicalizes JSON deterministically regardless of key order", () => {
    const a = { z: 1, a: { d: 4, b: [3, { y: 2, x: 1 }] } };
    const b = { a: { b: [3, { x: 1, y: 2 }], d: 4 }, z: 1 };

    expect(canonicalizeJson(a)).toBe(canonicalizeJson(b));
  });

  it("produces identical hashes for equivalent inputs and changes on any field mutation", () => {
    const base = {
      previousHash: GENESIS_HASH,
      tenantId: "tenant-1",
      actorId: "user-1",
      actorType: "user",
      action: "task.created",
      resourceType: "task",
      resourceId: "task-1",
      payload: { title: "Ship CI", priority: "HIGH" },
      createdAt: "2026-12-01T12:00:00.000Z",
    };

    const h1 = computeAuditHash(base);
    const h2 = computeAuditHash({
      ...base,
      payload: { priority: "HIGH", title: "Ship CI" },
    });

    expect(h1).toMatch(/^[a-f0-9]{64}$/);
    expect(h1).toBe(h2);

    // Mutating any field breaks the hash
    expect(computeAuditHash({ ...base, action: "task.deleted" })).not.toBe(h1);
    expect(computeAuditHash({ ...base, previousHash: "1".repeat(64) })).not.toBe(h1);
    expect(
      computeAuditHash({ ...base, payload: { title: "Tampered", priority: "HIGH" } }),
    ).not.toBe(h1);
  });
});
