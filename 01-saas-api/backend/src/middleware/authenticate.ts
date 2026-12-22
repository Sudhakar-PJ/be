import { Request, Response, NextFunction } from "express";
import { ForbiddenError, ServiceUnavailableError, UnauthorizedError } from "../lib/apiError";
import { verifyAccessToken } from "../lib/crypto";
import { getRequestContext } from "../lib/context";
import { TenantRole } from "../types/express";
import { hashPat, hasRequiredScope, PAT_PREFIX, PatScope } from "../lib/pat";
import { query, withTenantTransaction } from "../config/database";
import { logger } from "../config/logger";
import { redis } from "../config/redis";
import { authTokenDenylistHitsTotal } from "../metrics/auth.metrics";
import { authenticatedRateLimiter } from "./rate-limiter";
import { cacheAside, patCacheKey } from "../lib/cache";
import { sessionRevokedKey, userRevokedBeforeKey } from "../lib/revocation";

interface PatLookupRow {
  id: string;
  tenant_id: string;
  user_id: string;
  scopes: string[];
  expires_at: Date | null;
  revoked_at: Date | null;
  email: string;
  tenant_role: TenantRole | null;
}

const PAT_LAST_USED_THROTTLE_MS = 60_000;
const patLastUsedCache = new Map<string, number>();

/**
 * Dual-Authentication Middleware:
 * Inspects Authorization: Bearer <token>.
 * - Routes tokens starting with 'pat_live_' to database-backed PAT verification.
 * - Routes all other tokens to in-memory RS256 JWT verification.
 */
export async function authenticate(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      throw new UnauthorizedError(
        "Missing or Invalid Authorization header. Expected 'Bearer <token>",
        "MISSING_TOKEN",
      );
    }

    const token = authHeader.slice(7).trim();
    if (!token) throw new UnauthorizedError("Bearer token is empty", "INVALID_TOKEN");

    if (token.startsWith(PAT_PREFIX)) {
      await authenticatePat(token, req);
    } else {
      await authenticateJwt(token, req);
    }
    await authenticatedRateLimiter(req, _res, next);
  } catch (error) {
    next(error);
  }
}

/**
 * Authenticates a Personal Access Token (PAT).
 */
async function authenticatePat(token: string, req: Request): Promise<void> {
  const tokenHash = hashPat(token);

  const pat = await cacheAside<PatLookupRow>({
    key: patCacheKey(tokenHash),
    ttlSeconds: 60,
    jitterSeconds: 15,
    negativeTtlSeconds: 15,
    loader: async () => {
      const result = await query<PatLookupRow>(
        `SELECT
          id,
          tenant_id,
          user_id,
          scopes,
          expires_at,
          revoked_at,
          email,
          tenant_role
         FROM resolve_pat_by_hash($1)`,
        [tokenHash],
      );
      return result.rows[0] ?? null;
    },
  });

  if (!pat)
    throw new UnauthorizedError("Invalid or non-existent Personal Access Token", "INVALID_PAT");

  if (pat.revoked_at)
    throw new UnauthorizedError("Personal Access Token has been revoked", "PAT_REVOKED");

  if (pat.expires_at && new Date(pat.expires_at).getTime() <= Date.now())
    throw new UnauthorizedError("Personal Access Token has expired", "PAT_EXPIRED");

  if (!pat.tenant_role)
    throw new UnauthorizedError(
      "The token creator is no longer an active member of this tenant",
      "PAT_TENANT_ACCESS_LOST",
    );

  // Throttled non-blocking audit timestamp update (at most once per 60s per PAT)
  const now = Date.now();
  const lastUpdatedAt = patLastUsedCache.get(pat.id) ?? 0;
  if (now - lastUpdatedAt >= PAT_LAST_USED_THROTTLE_MS) {
    patLastUsedCache.set(pat.id, now);
    withTenantTransaction(pat.tenant_id, (client) =>
      client.query(
        `UPDATE personal_access_tokens
         SET last_used_at = CURRENT_TIMESTAMP
         WHERE id = $1
           AND (last_used_at IS NULL OR last_used_at < CURRENT_TIMESTAMP - INTERVAL '1 minute')`,
        [pat.id],
      ),
    ).catch((err: unknown) => {
      patLastUsedCache.delete(pat.id);
      logger.error({ err, patId: pat.id }, "Failed to update PAT last_used_at timestamp");
    });
  }

  req.user = {
    id: pat.user_id,
    email: pat.email,
  };

  req.auth = {
    type: "PAT",
    scopes: pat.scopes,
    patId: pat.id,
  };

  req.tenant = {
    id: pat.tenant_id,
    role: pat.tenant_role,
  };

  const store = getRequestContext();
  if (store) {
    store.userId = pat.user_id;
    store.authType = "PAT";
    store.tenantId = pat.tenant_id;
    store.tenantRole = pat.tenant_role;
  }
}

/**
 * Authenticates an RS256 JWT Access Token and verifies it against the Redis revocation denylist.
 */
async function authenticateJwt(token: string, req: Request): Promise<void> {
  const decoded = verifyAccessToken(token);

  // Always check the per-user "revoke everything before T" marker; check the per-token
  // jti denylist and the signed-out-session (sid) denylist too when the token carries them.
  {
    const sid = typeof decoded.sid === "string" ? decoded.sid : undefined;
    const denylistKeys = [
      userRevokedBeforeKey(decoded.sub),
      ...(decoded.jti ? [`denylist:jwt:${decoded.jti}`] : []),
      ...(sid ? [sessionRevokedKey(sid)] : []),
    ];

    let results: (string | null)[];
    try {
      results = await redis.mget(...denylistKeys);
    } catch (err) {
      logger.error(
        { err: err instanceof Error ? err.message : String(err), jti: decoded.jti },
        "Redis unavailable during JWT revocation check — failing closed",
      );
      throw new ServiceUnavailableError(
        "Authentication revocation service is temporarily unavailable",
        "AUTH_REVOCATION_UNAVAILABLE",
      );
    }

    const userBeforeRaw = results[0];
    // Every key after the first is a plain "revoked" marker (jti or sid).
    const markerRevoked = results.slice(1).some((value) => value !== null && value !== undefined);
    const tokenIssuedMs = decoded.issuedAtMs ?? decoded.iat * 1000;
    const userRevoked =
      userBeforeRaw !== null &&
      userBeforeRaw !== undefined &&
      tokenIssuedMs <= Number(userBeforeRaw);

    if (markerRevoked || userRevoked) {
      authTokenDenylistHitsTotal.inc();
      throw new UnauthorizedError("Access token has been revoked", "TOKEN_REVOKED");
    }
  }

  req.user = {
    id: decoded.sub,
    email: decoded.email,
  };
  req.auth = {
    type: "JWT",
    scopes: ["*"],
    authMethod: decoded.authMethod ?? "password",
    mfaVerified: decoded.mfa === true,
    authTimeMs: decoded.authTime ?? decoded.issuedAtMs ?? decoded.iat * 1000,
    ...(typeof decoded.sid === "string" ? { sessionFamilyId: decoded.sid } : {}),
  };
  const store = getRequestContext();
  if (store) {
    store.userId = decoded.sub;
    store.authType = "JWT";
  }
}

/**
 * Enforces granular scope permissions on routes.
 * JWT callers automatically pass with wildcard permissions.
 * PAT callers must satisfy the required scope via exact match, resource write, or '*'.
 */
export function requireScope(requiredScope: PatScope) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth)
      throw new UnauthorizedError(
        "Authentication required before evaluating scopes",
        "AUTH_REQUIRED",
      );

    if (!hasRequiredScope(req.auth.scopes, requiredScope))
      throw new ForbiddenError(
        `Insufficient token scopes. This endpoint requires the '${requiredScope}' permission.`,
        "INSUFFICIENT_SCOPE",
      );

    next();
  };
}

/**
 * Ensures the request originates from an interactive user session (JWT).
 * Rejects machine-to-machine API keys (PATs) to prevent token nesting
 * and unauthorized administrative credential creation.
 */
export function requireUserSession(req: Request, _res: Response, next: NextFunction): void {
  if (req.auth?.type === "PAT") {
    throw new ForbiddenError(
      "Personal Access Tokens cannot perform this administrative action. Interactive user session authentication (JWT) is required.",
      "PAT_ACTION_DISALLOWED",
    );
  }
  next();
}
