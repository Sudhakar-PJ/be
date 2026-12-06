import { type NextFunction, type Request, type Response } from "express";
import { pool } from "../config/database";
import { env } from "../config/env";
import { ServiceUnavailableError } from "../lib/apiError";
import { dbLoadShedTotal } from "../metrics/database.metrics";

export interface PoolLike {
  waitingCount: number;
}

/**
 * Fails fast when the database pool is saturated.
 *
 * Without this, a burst (or a slow database) makes every new request queue for a
 * pooled connection for up to the connection timeout, so latency balloons for
 * everyone and the replica keeps accepting work it cannot finish. Past the threshold
 * it is better to answer 503 + Retry-After immediately: clients back off, the load
 * balancer can route elsewhere, and requests already queued still complete.
 */
export function createLoadShedder(
  db: PoolLike = pool,
  maxWaiting: number = env.DATABASE_POOL_MAX_WAITING,
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    // Probes report their own status; shedding them would hide the overload.
    if (req.path.startsWith("/health") || req.path.startsWith("/ready")) {
      next();
      return;
    }
    if (db.waitingCount >= maxWaiting) {
      dbLoadShedTotal.inc();
      res.setHeader("Retry-After", "1");
      next(
        new ServiceUnavailableError(
          "The service is temporarily overloaded. Please retry shortly.",
          "SERVICE_OVERLOADED",
        ),
      );
      return;
    }
    next();
  };
}

export const loadShedder = createLoadShedder();
