import { describe, expect, it } from "vitest";
import { BadRequestError } from "../../src/lib/apiError";
import {
  buildPaginatedResult,
  decodeCursor,
  DEFAULT_PAGE_SIZE,
  encodeCursor,
  MAX_PAGE_SIZE,
  normalizeLimit,
  resolveKeysetParams,
} from "../../src/lib/pagination";

describe("pagination utilities", () => {
  it("roundtrips a microsecond-precision cursor", () => {
    const payload = {
      createdAt: "2026-12-01T15:30:00.123456Z",
      id: "019384a2-7c1b-7000-8000-000000000001",
    };

    const encoded = encodeCursor(payload);
    expect(encoded).not.toContain("+");
    expect(encoded).not.toContain("/");
    expect(decodeCursor(encoded)).toEqual(payload);
  });

  it("throws BadRequestError on malformed or tampered cursors", () => {
    expect(() => decodeCursor("not-valid-base64-json")).toThrow(BadRequestError);

    const badDateCursor = Buffer.from(
      JSON.stringify({ createdAt: "not-a-date", id: "123" }),
      "utf8",
    ).toString("base64url");
    expect(() => decodeCursor(badDateCursor)).toThrow(BadRequestError);

    const missingIdCursor = Buffer.from(
      JSON.stringify({ createdAt: "2026-12-01T00:00:00.000Z" }),
      "utf8",
    ).toString("base64url");
    expect(() => decodeCursor(missingIdCursor)).toThrow(BadRequestError);
  });

  it("clamps limits to [1, MAX_PAGE_SIZE] and defaults invalid values", () => {
    expect(normalizeLimit(undefined)).toBe(DEFAULT_PAGE_SIZE);
    expect(normalizeLimit(null)).toBe(DEFAULT_PAGE_SIZE);
    expect(normalizeLimit("")).toBe(DEFAULT_PAGE_SIZE);
    expect(normalizeLimit(0)).toBe(DEFAULT_PAGE_SIZE);
    expect(normalizeLimit(-10)).toBe(DEFAULT_PAGE_SIZE);
    expect(normalizeLimit("abc")).toBe(DEFAULT_PAGE_SIZE);
    expect(normalizeLimit(5.9)).toBe(5);
    expect(normalizeLimit(500)).toBe(MAX_PAGE_SIZE);
  });

  it("computes fetchLimit = limit + 1 in resolveKeysetParams", () => {
    const cursor = encodeCursor({
      createdAt: "2026-12-01T00:00:00.000000Z",
      id: "id-1",
    });

    const params = resolveKeysetParams({ cursor, limit: 25 });
    expect(params.limit).toBe(25);
    expect(params.fetchLimit).toBe(26);
    expect(params.cursorPayload?.id).toBe("id-1");
  });

  it("slices LIMIT+1 rows and uses custom getCursor when provided", () => {
    const rows = [
      { id: "1", created_at: "2026-12-01T00:00:03.000001Z" },
      { id: "2", created_at: "2026-12-01T00:00:02.000002Z" },
      { id: "3", created_at: "2026-12-01T00:00:01.000003Z" },
    ];

    const page = buildPaginatedResult(rows, 2, (item) => ({
      createdAt: item.created_at,
      id: item.id,
    }));

    expect(page.items).toHaveLength(2);
    expect(page.pageInfo.hasNextPage).toBe(true);
    expect(page.pageInfo.endCursor).not.toBeNull();
    expect(decodeCursor(page.pageInfo.endCursor!)).toEqual({
      createdAt: "2026-12-01T00:00:02.000002Z",
      id: "2",
    });
  });
});
