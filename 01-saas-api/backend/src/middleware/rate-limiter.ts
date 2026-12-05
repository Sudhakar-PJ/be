import { Request, Response, NextFunction } from "express";
import { redis } from "../config/redis";
import { TooManyRequestsError } from "../lib/apiError";
import { rateLimitHitsTotal } from "../metrics/redis.metrics";
import { logger } from "../config/logger";
import { type TenantPlan } from "../types/express";

/**
 * Atomic Lua script implementing a Sliding Window rate limiter via Redis Sorted Sets (ZSET).
 *
 * KEYS[1]: Rate limit Redis key (e.g., 'rl:auth:ip:127.0.0.1')
 * ARGV[1]: Current Unix timestamp in milliseconds (now)
 * ARGV[2]: Window duration in milliseconds (windowMs)
 * ARGV[3]: Maximum requests permitted within the window (limit)
 *
 * Returns: [allowed (0 or 1), remaining, resetTimestampSeconds, retryAfterSeconds]
 */
const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local clearBefore = now - window

-- 1. Evict timestamps that fell outside the sliding window
redis.call('ZREMRANGEBYSCORE', key, '-inf', clearBefore)

-- 2. Count active requests within the window
local currentRequests = redis.call('ZCARD', key)

if currentRequests < limit then
  -- Allowed: Add current request timestamp with a unique sequence number
  local seq = redis.call('INCR', key .. ':seq')
  redis.call('ZADD', key, now, now .. ':' .. seq)

  -- Set TTL to clean up idle keys (window * 2 to keep memory tidy)
  local ttlSeconds = math.ceil((window * 2) / 1000)
  redis.call('EXPIRE', key, ttlSeconds)
  redis.call('EXPIRE', key .. ':seq', ttlSeconds)

  local remaining = limit - currentRequests - 1
  local resetAt = math.ceil((now + window) / 1000)
  return { 1, remaining, resetAt, 0 }
else
  -- Blocked: Determine when the oldest request in the window expires
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local resetTime = now + window
  if oldest and oldest[2] then
    resetTime = tonumber(oldest[2]) + window
  end

  local retryAfter = math.max(1, math.ceil((resetTime - now) / 1000))
  local resetAt = math.ceil(resetTime / 1000)
  return { 0, 0, resetAt, retryAfter }
end
`;

export interface RateLimiterOptions {
  windowMs: number;
  limit: number | ((req: Request) => number);
  keyPrefix?: string;
  keyGenerator?: (req: Request) => string;
  skip?: (req: Request) => boolean;
}

/**
 * Pre-auth key generator: strictly uses sanitized client IP (never inspects unverified headers).
 */
export function ipKeyGenerator(req: Request): string {
  const clientIp = req.ip || req.socket.remoteAddress || "unknown";
  return `ip:${clientIp}`;
}

/**
 * Post-auth key generator: strictly keys by cryptographically verified identity (PAT ID or User ID).
 * Falls back to sanitized IP only if called on an unauthenticated route.
 */
export function identityKeyGenerator(req: Request): string {
  if (req.auth?.type === "PAT" && req.auth.patId) {
    return `pat:${req.auth.patId}`;
  }
  if (req.user?.id) {
    return `user:${req.user.id}`;
  }
  return ipKeyGenerator(req);
}

/**
 * Creates an Express middleware that enforces sliding-window rate limits via Redis Lua.
 */
export function rateLimiter(options: RateLimiterOptions) {
  const { windowMs, limit, keyPrefix = "rl:gen", keyGenerator = ipKeyGenerator, skip } = options;

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (skip && skip(req)) {
      return next();
    }

    try {
      const resolvedLimit = typeof limit === "function" ? limit(req) : limit;
      const identifier = keyGenerator(req);
      const redisKey = `${keyPrefix}:${identifier}`;
      const now = Date.now();

      // Execute atomic Lua script in Redis; fail-open on Redis outage to preserve availability
      let result: [number, number, number, number];
      try {
        result = (await redis.eval(
          SLIDING_WINDOW_LUA,
          1,
          redisKey,
          now.toString(),
          windowMs.toString(),
          resolvedLimit.toString(),
        )) as [number, number, number, number];
      } catch (redisErr) {
        logger.warn(
          { err: redisErr instanceof Error ? redisErr.message : String(redisErr), keyPrefix },
          "Rate limiter Redis failure: failing open to preserve API availability",
        );
        return next();
      }

      const [allowed, remaining, resetAt, retryAfter] = result;

      // Attach standard IETF RateLimit headers
      res.setHeader("RateLimit-Limit", resolvedLimit.toString());
      res.setHeader("RateLimit-Remaining", Math.max(0, remaining).toString());
      res.setHeader("RateLimit-Reset", resetAt.toString());

      if (allowed === 1) {
        return next();
      }

      // Record rate limit block in Prometheus
      const limiterType = keyPrefix.includes("auth") ? "auth" : "api";
      rateLimitHitsTotal.inc({ limiter: limiterType });

      // Rate limit exceeded: attach Retry-After header and reject with 429
      res.setHeader("Retry-After", retryAfter.toString());
      throw new TooManyRequestsError(
        `Too many requests. You have exceeded your rate limit of ${resolvedLimit} requests per ${Math.round(windowMs / 1000)} seconds. Please retry after ${retryAfter} seconds.`,
      );
    } catch (error) {
      next(error);
    }
  };
}

/**
 * Sensitive Auth Rate Limiter: 20 requests per minute per IP.
 * Protects login, signup, and refresh routes against credential stuffing.
 */
export const authRateLimiter = rateLimiter({
  windowMs: 60 * 1000, // 1 minute
  limit: 20,
  keyPrefix: "rl:auth",
  keyGenerator: ipKeyGenerator,
});

export const PLAN_RATE_LIMITS: Record<TenantPlan, number> = {
  FREE: 60,
  PRO: 600,
  ENTERPRISE: 3000,
};

/** Highest per-identity budget any plan grants; the outer limiters must not undercut it. */
const MAX_PLAN_RATE_LIMIT = Math.max(...Object.values(PLAN_RATE_LIMITS));

/**
 * Pre-Auth Edge API Rate Limiter, per sanitized IP.
 * Protects against unauthenticated / forged-token floods before authenticate() runs.
 * Set above the top plan limit (with headroom for several users behind one NAT) so it
 * never becomes the effective cap for a paying tenant; plan quotas live in tieredRateLimiter.
 */
export const apiRateLimiter = rateLimiter({
  windowMs: 60 * 1000, // 1 minute
  limit: MAX_PLAN_RATE_LIMIT * 2,
  keyPrefix: "rl:api:ip",
  keyGenerator: ipKeyGenerator,
  skip: (req: Request) => {
    const path = req.path;
    return (
      path.startsWith("/health") ||
      path.startsWith("/ready") ||
      path.startsWith("/auth") ||
      path === "/metrics"
    );
  },
});

/**
 * Post-Auth Identity Rate Limiter: per verified User ID or PAT ID, across all tenants.
 * Runs inside authenticate() only after JWT/PAT verification succeeds. It is a global
 * ceiling, not the plan quota: it previously sat at 100/min, which silently capped
 * PRO (600) and ENTERPRISE (3000) tenants at 100.
 */
export const authenticatedRateLimiter = rateLimiter({
  windowMs: 60 * 1000, // 1 minute
  limit: MAX_PLAN_RATE_LIMIT,
  keyPrefix: "rl:api:identity",
  keyGenerator: identityKeyGenerator,
});

/**
 * Rate-limit bucket for the tiered limiter.
 * FREE workspaces share one bucket per tenant, so inviting more members (or minting
 * more PATs) cannot multiply the free quota. Paid plans get a bucket per identity.
 */
export function tierKeyGenerator(req: Request): string {
  const tenantId = req.tenant?.id ?? "none";
  if ((req.tenant?.plan ?? "FREE") === "FREE") return `${tenantId}:tenant`;
  return `${tenantId}:${identityKeyGenerator(req)}`;
}

/**
 * Post-Tenant Tiered Rate Limiter:
 * Enforces workspace subscription SLA (FREE: 60/min per workspace,
 * PRO: 600/min and ENTERPRISE: 3,000/min per identity within the workspace).
 */
export const tieredRateLimiter = rateLimiter({
  windowMs: 60 * 1000,
  limit: (req: Request) => PLAN_RATE_LIMITS[req.tenant?.plan ?? "FREE"],
  keyPrefix: "rl:tier",
  keyGenerator: tierKeyGenerator,
});
