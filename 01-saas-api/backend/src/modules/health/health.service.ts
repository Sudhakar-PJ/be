import { pool } from "../../config/database";
import { redis } from "../../config/redis";
import { env } from "../../config/env";
import { logger } from "../../config/logger";

export interface LivenessResult {
  status: "alive" | "degraded";
  uptimeSeconds: number;
  eventLoopLagMs: number;
  memory: {
    heapUsedMB: number;
    heapTotalMB: number;
    rssMB: number;
  };
  timestamp: string;
}

export interface SubsystemCheck {
  status: "up" | "down";
  latencyMs: number;
  error?: string;
}

/** Why readiness failed (absent when ready). */
export type ReadinessFailureReason =
  "shutting_down" | "event_loop_saturated" | "dependency_unavailable";

export interface ReadinessResult {
  status: "ready" | "unhealthy";
  reason?: ReadinessFailureReason;
  /** Event-loop lag measured for this probe (0 while shutting down, when it isn't measured). */
  eventLoopLagMs: number;
  checks: {
    database: "connected" | "disconnected";
    redis: "connected" | "disconnected";
  };
  details: {
    database: SubsystemCheck;
    redis: SubsystemCheck;
  };
  timestamp: string;
}

/**
 * Executes an async task with a strict timeout guard.
 * Prevents hanging sockets from blocking Kubernetes probe responses.
 */
async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  operationName: string,
): Promise<T> {
  let timeoutId: NodeJS.Timeout;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error(`${operationName} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timeoutId.unref();
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    clearTimeout(timeoutId!);
  }
}

/**
 * Measures the single-threaded event loop responsiveness of the Node.js process.
 */
function measureEventLoopLag(): Promise<number> {
  const start = process.hrtime.bigint();
  return new Promise((resolve) => {
    setImmediate(() => {
      const lagNs = process.hrtime.bigint() - start;
      const lagMs = Number(lagNs) / 1e6;
      resolve(Math.round(lagMs * 100) / 100);
    });
  });
}

/** Event-loop lag above which this replica stops taking new traffic (local overload). */
const READINESS_MAX_EVENT_LOOP_LAG_MS = 1000;

export class HealthService {
  private shuttingDown = false;

  constructor(private readonly requireDependencies: boolean = env.READINESS_REQUIRE_DEPENDENCIES) {}

  setShuttingDown(value: boolean): void {
    this.shuttingDown = value;
  }
  /**
   * Liveness Probe: Verifies the process is alive, unblocked, and has healthy memory.
   * MUST NEVER check external databases or network services.
   */
  async checkLiveness(): Promise<LivenessResult> {
    const lagMs = await measureEventLoopLag();
    const mem = process.memoryUsage();

    // If event loop lag is > 1000ms, the main thread is severely saturated
    const isDegraded = lagMs > 1000;

    return {
      status: isDegraded ? "degraded" : "alive",
      uptimeSeconds: Math.floor(process.uptime()),
      eventLoopLagMs: lagMs,
      memory: {
        heapUsedMB: Math.round(mem.heapUsed / 1024 / 1024),
        heapTotalMB: Math.round(mem.heapTotal / 1024 / 1024),
        rssMB: Math.round(mem.rss / 1024 / 1024),
      },
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Readiness Probe: should this replica receive traffic?
   *
   * Gated on LOCAL conditions only: shutting down, or the event loop saturated.
   * PostgreSQL and Redis are still checked and reported in `checks`/`details` (for
   * dashboards and alerts), but by default they do not fail readiness. They are
   * shared by every replica, so a short blip would mark ALL replicas unready at once
   * and the load balancer would have no backends: a full outage instead of a degraded
   * one where requests fail fast with clear errors. Likewise a saturated DB pool
   * (probe times out) must not pull replicas out under load, which only concentrates
   * traffic on the rest. Set READINESS_REQUIRE_DEPENDENCIES=true to restore the
   * strict behaviour.
   */
  async checkReadiness(): Promise<ReadinessResult> {
    if (this.shuttingDown) {
      return {
        status: "unhealthy",
        reason: "shutting_down",
        eventLoopLagMs: 0,
        checks: {
          database: "disconnected",
          redis: "disconnected",
        },
        details: {
          database: { status: "down", latencyMs: 0, error: "Server is shutting down" },
          redis: { status: "down", latencyMs: 0, error: "Server is shutting down" },
        },
        timestamp: new Date().toISOString(),
      };
    }

    const [dbCheck, redisCheck, lagMs] = await Promise.all([
      this.pingDatabase(),
      this.pingRedis(),
      measureEventLoopLag(),
    ]);

    const dependenciesUp = dbCheck.status === "up" && redisCheck.status === "up";
    const locallyHealthy = lagMs <= READINESS_MAX_EVENT_LOOP_LAG_MS;
    const isReady = locallyHealthy && (dependenciesUp || !this.requireDependencies);
    const reason: ReadinessFailureReason | undefined = isReady
      ? undefined
      : !locallyHealthy
        ? "event_loop_saturated"
        : "dependency_unavailable";

    return {
      status: isReady ? "ready" : "unhealthy",
      ...(reason && { reason }),
      eventLoopLagMs: lagMs,
      checks: {
        database: dbCheck.status === "up" ? "connected" : "disconnected",
        redis: redisCheck.status === "up" ? "connected" : "disconnected",
      },
      details: {
        database: dbCheck,
        redis: redisCheck,
      },
      timestamp: new Date().toISOString(),
    };
  }

  private async pingDatabase(): Promise<SubsystemCheck> {
    const start = process.hrtime.bigint();
    try {
      await withTimeout(pool.query("SELECT 1;"), 2000, "PostgreSQL query");
      const latencyMs = Number(process.hrtime.bigint() - start) / 1e6;
      return { status: "up", latencyMs: Math.round(latencyMs * 100) / 100 };
    } catch (err) {
      const latencyMs = Number(process.hrtime.bigint() - start) / 1e6;
      logger.error({ err }, "Readiness check: PostgreSQL ping failed");
      return {
        status: "down",
        latencyMs: Math.round(latencyMs * 100) / 100,
        error: (err as Error).message,
      };
    }
  }

  private async pingRedis(): Promise<SubsystemCheck> {
    const start = process.hrtime.bigint();
    try {
      const pong = await withTimeout(redis.ping(), 1000, "Redis ping");
      const latencyMs = Number(process.hrtime.bigint() - start) / 1e6;
      if (pong !== "PONG") {
        return {
          status: "down",
          latencyMs: Math.round(latencyMs * 100) / 100,
          error: `Unexpected Redis ping response: ${pong}`,
        };
      }
      return { status: "up", latencyMs: Math.round(latencyMs * 100) / 100 };
    } catch (err) {
      const latencyMs = Number(process.hrtime.bigint() - start) / 1e6;
      logger.error({ err }, "Readiness check: Redis ping failed");
      return {
        status: "down",
        latencyMs: Math.round(latencyMs * 100) / 100,
        error: (err as Error).message,
      };
    }
  }
}

export const healthService = new HealthService();
