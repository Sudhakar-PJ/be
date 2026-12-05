import { logger } from "../config/logger";
import { redis } from "../config/redis";

const NULL_SENTINEL = "__NULL__";
const inFlightLoads = new Map<string, Promise<unknown>>();

/**
 * Invalidation race fix (generation counter).
 *
 * Without it: request A misses, loads the OLD row from Postgres; meanwhile an admin
 * demotes the user and DELs the key; A then SETs the stale row back, and the old
 * role/PAT stays cached for a full TTL. Now every invalidation bumps `<key>:gen`, a
 * loader remembers the generation it started under, and its write is applied only if
 * the generation is unchanged (atomic compare-and-set in Lua).
 */
const GENERATION_TTL_SECONDS = 60 * 60;

export function cacheGenerationKey(key: string): string {
  return `${key}:gen`;
}

// KEYS[1]=key KEYS[2]=gen key; ARGV[1]=expected gen ARGV[2]=value ARGV[3]=ttl seconds
export const CONDITIONAL_SET_LUA = `
local current = redis.call('GET', KEYS[2]) or '0'
if current ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'EX', tonumber(ARGV[3]))
return 1
`;

// KEYS[1]=key KEYS[2]=gen key; ARGV[1]=gen ttl seconds
export const INVALIDATE_LUA = `
redis.call('INCR', KEYS[2])
redis.call('EXPIRE', KEYS[2], tonumber(ARGV[1]))
return redis.call('DEL', KEYS[1])
`;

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
    const genKey = cacheGenerationKey(key);
    let generation: string | null = null;
    try {
      generation = (await redis.get(genKey)) ?? "0";
    } catch {
      generation = null; // Redis down: skip the write below, serve from the loader.
    }

    const value = await loader();

    // 3. Populate Redis best-effort, only if no invalidation happened during the load
    try {
      if (generation !== null) {
        const jitter = jitterSeconds > 0 ? Math.floor(Math.random() * (jitterSeconds + 1)) : 0;
        const payload = value === null ? NULL_SENTINEL : JSON.stringify(value);
        const ttl = value === null ? negativeTtlSeconds : ttlSeconds + jitter;
        await redis.eval(CONDITIONAL_SET_LUA, 2, key, genKey, generation, payload, String(ttl));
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
    await redis.eval(
      INVALIDATE_LUA,
      2,
      key,
      cacheGenerationKey(key),
      String(GENERATION_TTL_SECONDS),
    );
  } catch (err) {
    logger.warn(
      { err: err instanceof Error ? err.message : String(err), key },
      "Cache invalidation failed",
    );
  }
}
