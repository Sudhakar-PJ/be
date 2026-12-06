import { describe, expect, it } from "vitest";
import { resolveCorrelationId } from "../../src/middleware/correlation";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("correlation id resolution", () => {
  it("keeps a valid upstream UUID (normalized to lower case)", () => {
    const id = "0192F0C1-7E0B-7C3A-9B1D-2E5F6A7B8C9D";
    expect(resolveCorrelationId(id)).toBe(id.toLowerCase());
  });

  it("falls back to x-request-id when x-correlation-id is absent", () => {
    const id = "0192f0c1-7e0b-7c3a-9b1d-2e5f6a7b8c9d";
    expect(resolveCorrelationId(undefined, id)).toBe(id);
  });

  it("replaces non-UUID ids (e.g. nginx $request_id) so job contracts still validate", () => {
    const nginxId = "7f3c2a9e8b1d4c6f9a0e1b2c3d4e5f60";
    const resolved = resolveCorrelationId(nginxId, "also-not-a-uuid");
    expect(resolved).not.toBe(nginxId);
    expect(resolved).toMatch(UUID);
  });

  it("rejects oversized or injected values", () => {
    expect(resolveCorrelationId("x".repeat(10_000))).toMatch(UUID);
    expect(resolveCorrelationId('abc\n{"level":"fatal"}')).toMatch(UUID);
    expect(resolveCorrelationId(["a", "b"])).toMatch(UUID);
  });
});
