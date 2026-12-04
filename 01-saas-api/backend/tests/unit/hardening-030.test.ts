import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { UnauthorizedError } from "../../src/lib/apiError";
import { authenticate } from "../../src/middleware/authenticate";
import { OutboxRepository } from "../../src/modules/outbox/outbox.repository";
import { outboxEventsFailedTotal } from "../../src/metrics/queue.metrics";

describe("0.30 Smaller Hardening Items", () => {
  it("rejects Authorization headers without a space after Bearer (e.g. 'BearerEvil token')", async () => {
    const req = {
      headers: { authorization: "BearerEvil some-token" },
    } as unknown as Request;
    const res = {} as Response;
    const next = vi.fn();

    await authenticate(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    const err = next.mock.calls[0]?.[0] as UnauthorizedError;
    expect(err).toBeInstanceOf(UnauthorizedError);
    expect(err.code).toBe("MISSING_TOKEN");
  });

  it("exposes outboxEventsFailedTotal metric and OutboxRepository.pruneProcessed", () => {
    expect(outboxEventsFailedTotal).toBeDefined();
    expect(typeof OutboxRepository.prototype.pruneProcessed).toBe("function");
  });
});
