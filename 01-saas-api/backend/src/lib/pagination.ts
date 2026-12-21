// Target file: 01-saas-api/backend/src/lib/pagination.ts

import { z } from "zod";
import { BadRequestError } from "./apiError";

export interface CursorPayload {
  createdAt: string; // ISO 8601 string (with microsecond precision)
  id: string; // UUID tie-breaker
}

export interface PageInfo {
  hasNextPage: boolean;
  endCursor: string | null;
  /** Only when asked for (GET /tasks?includeTotal=true): the whole filtered list, ignoring the cursor. */
  total?: number;
}

export interface PaginatedResult<T> {
  items: T[];
  pageInfo: PageInfo;
}

export interface KeysetOptions {
  cursor?: string | undefined;
  limit?: number | undefined;
}

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

export const paginationQueryFields = {
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
};

export const paginationQuerySchema = z.object({
  query: z.object(paginationQueryFields),
});

export type PaginationQuery = z.infer<typeof paginationQuerySchema>["query"];

/**
 * Encodes a (createdAt, id) tuple into a URL-safe Base64 opaque cursor.
 */
export function encodeCursor(payload: CursorPayload): string {
  const json = JSON.stringify(payload);
  return Buffer.from(json, "utf8").toString("base64url");
}

/**
 * Decodes a URL-safe Base64 string back into a verified (createdAt, id) tuple.
 * Throws BadRequestError if the cursor is malformed or tampered with.
 */
export function decodeCursor(cursor: string): CursorPayload {
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8");
    const parsed = JSON.parse(raw);

    if (
      !parsed ||
      typeof parsed.createdAt !== "string" ||
      typeof parsed.id !== "string" ||
      isNaN(Date.parse(parsed.createdAt))
    ) {
      throw new Error("Invalid cursor structure");
    }

    return {
      createdAt: parsed.createdAt,
      id: parsed.id,
    };
  } catch {
    throw new BadRequestError(
      "Invalid or corrupted pagination cursor",
      "INVALID_PAGINATION_CURSOR",
    );
  }
}

/**
 * Normalizes user-requested limit to enforce boundaries [1, MAX_PAGE_SIZE].
 */
export function normalizeLimit(rawLimit?: unknown): number {
  if (rawLimit === undefined || rawLimit === null || rawLimit === "") {
    return DEFAULT_PAGE_SIZE;
  }

  const parsed = Number(rawLimit);
  if (isNaN(parsed) || parsed < 1) {
    return DEFAULT_PAGE_SIZE;
  }

  return Math.min(Math.floor(parsed), MAX_PAGE_SIZE);
}

/**
 * Decodes optional cursor and enforces bounded [1, MAX_PAGE_SIZE] fetch limits.
 */
export function resolveKeysetParams(options: KeysetOptions = {}): {
  cursorPayload: CursorPayload | undefined;
  limit: number;
  fetchLimit: number;
} {
  const cursorPayload = options.cursor ? decodeCursor(options.cursor) : undefined;
  const limit = normalizeLimit(options.limit);
  return {
    cursorPayload,
    limit,
    fetchLimit: limit + 1,
  };
}

/**
 * Generic helper that applies the LIMIT + 1 logic to any database result set.
 * Extracts items, determines hasNextPage, and builds the next endCursor.
 */
export function buildPaginatedResult<T extends { id: string }>(
  rawRows: T[],
  requestedLimit: number,
  getCursor?: (lastItem: T) => CursorPayload,
): PaginatedResult<T> {
  const hasNextPage = rawRows.length > requestedLimit;
  const items = hasNextPage ? rawRows.slice(0, requestedLimit) : rawRows;

  const lastItem = items[items.length - 1];
  let endCursor: string | null = null;
  if (lastItem) {
    if (getCursor) {
      endCursor = encodeCursor(getCursor(lastItem));
    } else if ("createdAt" in lastItem && typeof lastItem.createdAt === "string") {
      endCursor = encodeCursor({ createdAt: lastItem.createdAt, id: lastItem.id });
    }
  }

  return {
    items,
    pageInfo: {
      hasNextPage,
      endCursor,
    },
  };
}

/**
 * Maps raw DB rows (carrying full-precision `cursor_ts`) into a keyset-paginated DTO page.
 */
export function buildKeysetPage<
  TRow extends { id: string; cursor_ts: string },
  TDto extends { id: string },
>(rows: TRow[], limit: number, mapRow: (row: TRow) => TDto): PaginatedResult<TDto> {
  const items = rows.map(mapRow);
  const lastIndex = Math.min(rows.length, limit) - 1;
  const lastRecord = lastIndex >= 0 ? rows[lastIndex] : undefined;

  return buildPaginatedResult(items, limit, (lastItem) => ({
    createdAt: lastRecord?.cursor_ts ?? "",
    id: lastItem.id,
  }));
}
