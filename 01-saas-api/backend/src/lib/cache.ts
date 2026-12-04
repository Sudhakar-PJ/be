import { logger } from "../config/logger";
import { redis } from "../config/redis";

const NULL_SENTINEL = "__NULL__";
const inFlightLoads = new Map<string, Promise<unknown>>();

export interface CacheAsideOptions<T> {
  key: string;
  ttlSeconds: number;
  jitterSeconds?: number;
  negativeTtlSeconds?: number;
  loader: () => Promise<T | null>;
}

export function tenantMembershipCacheKey(tenantId: string, userId: string): string {
  return `cache:tenant_member:${tenantId}:${userId}`;
}

export function patCacheKey(tokenHash: string): string {
  return `cache:pat:${tokenHash}`;
}

/**
 * Cache-Aside helper with:
 * - In-process single-flight coalescing (stampede protection)
 * - Random TTL jitter (prevents synchronized expiration)
 * - Short-TTL negative caching (prevents cache penetration)
 * - Redis fail-open (falls back to loader if Redis is unavailable)
 */
export async function cacheAside<T>(options: CacheAsideOptions<T>): Promise<T | null> {
  const { key, ttlSeconds, jitterSeconds = 10, negativeTtlSeconds = 15, loader } = options;

  // 1. Try Redis first (fail-open to loader if Redis errors)
  try {
    const cached = await redis.get(key);
    if (cached === NULL_SENTINEL) {
      return null;
    }
    if (cached !== null) {
      return JSON.parse(cached) as T;
    }
  } catch (err) {
    logger.warn(
      { err: err instanceof Error ? err.message : String(err), key },
      "Cache-aside Redis read failed; falling back to loader",
    );
  }

  // 2. Single-flight coalescing: share in-flight DB load across concurrent callers
  const existingLoad = inFlightLoads.get(key);
  if (existingLoad) {
    return (await existingLoad) as T | null;
  }

  const loadPromise = (async (): Promise<T | null> => {
    const value = await loader();

    // 3. Populate Redis best-effort
    try {
      if (value === null) {
        await redis.set(key, NULL_SENTINEL, "EX", negativeTtlSeconds);
      } else {
        const jitter = jitterSeconds > 0 ? Math.floor(Math.random() * (jitterSeconds + 1)) : 0;
        await redis.set(key, JSON.stringify(value), "EX", ttlSeconds + jitter);
      }
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err), key },
        "Cache-aside Redis write failed",
      );
    }

    return value;
  })();

  inFlightLoads.set(key, loadPromise);
  try {
    return await loadPromise;
  } finally {
    inFlightLoads.delete(key);
  }
}

export async function invalidateCache(key: string): Promise<void> {
  try {
    await redis.del(key);
  } catch (err) {
    logger.warn(
      { err: err instanceof Error ? err.message : String(err), key },
      "Cache invalidation failed",
    );
  }
}
