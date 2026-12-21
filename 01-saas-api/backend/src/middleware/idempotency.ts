import { type Request, type Response, type NextFunction } from "express";
import { redis } from "../config/redis";
import { ApiError, ConflictError, BadRequestError, ServiceUnavailableError } from "../lib/apiError";
import crypto from "crypto";
import { canonicalizeJson } from "../modules/audit/audit.service";

const IDEMPOTENCY_HEADER = "idempotency-key";
const IN_FLIGHT_TTL_SECONDS = 120; // 2 minutes lock
const CACHE_TTL_SECONDS = 86400; // 24 hours response cache

interface IdempotencyRecord {
  status: "PROCESSING" | "COMPLETED";
  requestHash: string;
  statusCode?: number;
  body?: unknown;
}

function hashRequestBody(body: unknown): string {
  const canonical = canonicalizeJson(body ?? {});
  return crypto.createHash("sha256").update(canonical).digest("hex");
}
export interface IdempotencyOptions {
  required?: boolean;
  /**
   * False for creates whose response carries a show-once secret (a token, a signing
   * secret). The key still guarantees exactly-once execution, but only the outcome is
   * stored, never the body: a replay answers 409 IDEMPOTENT_REPLAY_SECRET_WITHHELD
   * instead of keeping the secret in Redis for a day and handing it out again.
   */
  storeBody?: boolean;
  /**
   * "user" for creates outside any workspace (POST /tenants): the key is scoped to the
   * signed-in user instead of a workspace. Default "tenant": no workspace, no idempotency.
   */
  scope?: "tenant" | "user";
}

/**
 * Ensures mutations (POST, PUT, PATCH) are executed exactly once per Idempotency-Key.
 * Replays cached response on duplicate submissions without touching controllers or DB.
 */
export function idempotency(options: IdempotencyOptions = { required: false }) {
  const storeBody = options.storeBody ?? true;
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      // 1. Extract Idempotency-Key header
      const rawKey = req.headers[IDEMPOTENCY_HEADER];
      const idempotencyKey = Array.isArray(rawKey) ? rawKey[0] : rawKey;

      if (!idempotencyKey) {
        if (options.required) {
          throw new BadRequestError(
            `Missing required '${IDEMPOTENCY_HEADER}' header for this operation`,
            "MISSING_IDEMPOTENCY_KEY",
          );
        }
        return next();
      }

      // Must be authenticated and within a tenant context (or, for user-scoped routes,
      // signed in: the key then belongs to the user alone).
      const tenantId = options.scope === "user" ? (req.user ? "user" : undefined) : req.tenant?.id;
      if (!tenantId) {
        return next();
      }

      const actorId = req.user?.id ?? "anon";
      const normalizedRoute = `${req.baseUrl}${req.path}`.replace(/\/+$/, "") || "";
      const redisKey = `idempotency:${tenantId}:${actorId}:${req.method.toUpperCase()}:${normalizedRoute}::${idempotencyKey}`;
      const requestHash = hashRequestBody(req.body);

      // 2. Attempt atomic lock acquisition with SET NX (Not Exists)
      let acquired: string | null;
      let existingRaw: string | null = null;
      try {
        const processingRecord: IdempotencyRecord = {
          status: "PROCESSING",
          requestHash,
        };
        // 2. Attempt atomic lock acquisition with SET NX (Not Exists)
        acquired = await redis.set(
          redisKey,
          JSON.stringify(processingRecord),
          "EX",
          IN_FLIGHT_TTL_SECONDS,
          "NX",
        );

        if (!acquired) {
          existingRaw = await redis.get(redisKey);
        }
      } catch {
        throw new ServiceUnavailableError(
          "Idempotency store is temporarily unavailable",
          "IDEMPOTENCY_UNAVAILABLE",
        );
      }

      if (!acquired) {
        if (!existingRaw) {
          return next();
        }

        const existingRecord: IdempotencyRecord = JSON.parse(existingRaw);

        // Enforce Stripe semantics: reusing an Idempotency-Key with a different payload -> 422
        if (existingRecord.requestHash !== requestHash) {
          throw new ApiError(
            422,
            "Unprocessable Entity",
            "This Idempotency-Key has already been used with a different request payload",
            "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH",
            true,
          );
        }

        if (existingRecord.status === "PROCESSING") {
          throw new ConflictError(
            "An identical request with this Idempotency-Key is currently in progress",
            "IDEMPOTENCY_IN_FLIGHT",
          );
        }

        if (
          existingRecord.status === "COMPLETED" &&
          existingRecord.statusCode &&
          !("body" in existingRecord)
        ) {
          throw new ConflictError(
            "This request already succeeded. Its secret is shown only once, so it can't be sent again.",
            "IDEMPOTENT_REPLAY_SECRET_WITHHELD",
          );
        }

        if (existingRecord.status === "COMPLETED" && existingRecord.statusCode) {
          // Replay cached response directly from Redis (bypass service, repo, DB)
          res.setHeader("X-Cache-Lookup", "HIT-IDEMPOTENT");
          res.status(existingRecord.statusCode).json(existingRecord.body);
          return;
        }
      }

      // 3. Intercept res.send / res.json to capture response payload
      const originalSend = res.send.bind(res);

      res.send = (body: unknown): Response => {
        // Only successful outcomes are replayed. A 4xx means the mutation was rejected
        // and its transaction rolled back, so nothing happened that a retry could
        // duplicate. Caching it would pin a stale error for 24h: a 400 from a typo'd
        // body, a 403 before the user's role was raised, a 409 that has since cleared.
        const shouldCache = res.statusCode >= 200 && res.statusCode < 300;

        if (shouldCache) {
          let parsedBody = body;
          if (typeof body === "string") {
            try {
              parsedBody = JSON.parse(body);
            } catch {
              parsedBody = body;
            }
          }

          const cacheRecord: IdempotencyRecord = {
            status: "COMPLETED",
            requestHash,
            statusCode: res.statusCode,
            ...(storeBody ? { body: parsedBody } : {}),
          };

          // Cache completed response in Redis for 24 hours (fire-and-forget)
          redis.set(redisKey, JSON.stringify(cacheRecord), "EX", CACHE_TTL_SECONDS).catch(() => {});
        } else {
          // Release the lock on any non-2xx so the client can safely retry
          redis.del(redisKey).catch(() => {});
        }

        return originalSend(body);
      };

      next();
    } catch (error) {
      next(error);
    }
  };
}
