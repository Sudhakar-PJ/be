import { Request, Response, NextFunction } from "express";
import { uuidv7 } from "uuidv7";
import { asyncLocalStorage } from "../lib/context";

export const CORRELATION_HEADER = "x-correlation-id";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Accepts an upstream correlation id only if it is a UUID.
 *
 * The id is copied into outbox payloads, whose job contracts require
 * `correlationId: z.string().uuid()`. Passing through arbitrary values (e.g. nginx's
 * 32-hex `$request_id`) made every email/webhook job fail validation permanently.
 * It also stops clients injecting oversized or log-forging strings. Anything else is
 * replaced with a fresh UUIDv7.
 */
export function resolveCorrelationId(...candidates: unknown[]): string {
  for (const candidate of candidates) {
    if (typeof candidate === "string" && UUID_PATTERN.test(candidate.trim())) {
      return candidate.trim().toLowerCase();
    }
  }
  return uuidv7();
}

export function correlationMiddleware(req: Request, res: Response, next: NextFunction): void {
  const correlationId = resolveCorrelationId(
    req.headers[CORRELATION_HEADER],
    req.headers["x-request-id"],
  );

  res.setHeader(CORRELATION_HEADER, correlationId);

  const userAgent = req.headers["user-agent"];
  asyncLocalStorage.run(
    {
      correlationId,
      // Picked up by audit/security logging so call sites need not thread them through.
      ipAddress: req.ip ?? req.socket.remoteAddress ?? undefined,
      userAgent: typeof userAgent === "string" ? userAgent : undefined,
    },
    () => {
      next();
    },
  );
}
