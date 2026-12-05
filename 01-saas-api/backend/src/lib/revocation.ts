import { env } from "../config/env";
import { redis } from "../config/redis";

const DURATION_UNITS_SECONDS: Record<string, number> = {
  s: 1,
  m: 60,
  h: 60 * 60,
  d: 24 * 60 * 60,
};

/**
 * Parses a jsonwebtoken-style duration ("900", "15m", "1h", "7d") into seconds.
 * Returns `fallbackSeconds` for anything it cannot parse.
 */
export function parseDurationSeconds(value: string, fallbackSeconds: number): number {
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);

  const match = /^(\d+)\s*([smhd])$/i.exec(trimmed);
  if (!match) return fallbackSeconds;

  const amount = Number(match[1]);
  const unit = DURATION_UNITS_SECONDS[match[2]!.toLowerCase()]!;
  return amount * unit;
}

/** Lifetime of an access JWT in seconds, derived from JWT_ACCESS_EXPIRES_IN. */
export function accessTokenTtlSeconds(): number {
  return parseDurationSeconds(env.JWT_ACCESS_EXPIRES_IN, 15 * 60);
}

export function userRevokedBeforeKey(userId: string): string {
  return `denylist:user_before:${userId}`;
}

/**
 * Invalidates every access JWT issued to `userId` up to now.
 *
 * `authenticate` rejects tokens whose issue time is <= the stored timestamp. The key
 * must outlive the longest-lived token, so its TTL tracks JWT_ACCESS_EXPIRES_IN
 * (plus a minute of clock-skew margin) instead of a hardcoded 15 minutes.
 */
export async function revokeAllAccessTokensForUser(
  userId: string,
  beforeMs: number = Date.now(),
): Promise<void> {
  await redis.setex(userRevokedBeforeKey(userId), accessTokenTtlSeconds() + 60, String(beforeMs));
}
