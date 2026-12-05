import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { query } from "../config/database";
import { BadRequestError, ForbiddenError, UnauthorizedError } from "../lib/apiError";
import { getRequestContext } from "../lib/context";
import { type TenantPlan, TenantRole } from "../types/express";
import { cacheAside, tenantMembershipCacheKey } from "../lib/cache";
import { mfaRepository } from "../modules/auth/mfa.repository";
import { tieredRateLimiter } from "./rate-limiter";

const uuidSchema = z.string().uuid("Invalid Tenant ID format. Must be a valid UUID.");

// Role hierarchy rank: higher index = higher privilege
const ROLE_HIERARCHY: Record<TenantRole, number> = {
  VIEWER: 1,
  MEMBER: 2,
  ADMIN: 3,
  OWNER: 4,
};

interface TenantMembershipCacheValue {
  role: TenantRole;
  enforce2fa: boolean;
  ssoRequired: boolean;
  allowedSsoDomains: string[];
  plan: TenantPlan;
}

function loadMembership(tenantId: string, userId: string) {
  return cacheAside<TenantMembershipCacheValue>({
    key: tenantMembershipCacheKey(tenantId, userId),
    ttlSeconds: 60,
    jitterSeconds: 15,
    negativeTtlSeconds: 15,
    loader: async () => {
      const result = await query<{
        role: TenantRole;
        enforce_2fa: boolean;
        sso_required: boolean;
        allowed_sso_domains: string[];
        plan: TenantPlan;
      }>(
        `SELECT tm.role, t.enforce_2fa, t.sso_required, t.allowed_sso_domains, t.plan
         FROM tenant_members tm
         JOIN tenants t ON t.id = tm.tenant_id
         WHERE tm.tenant_id = $1 AND tm.user_id = $2
         LIMIT 1`,
        [tenantId, userId],
      );
      const row = result.rows[0];
      return row
        ? {
            role: row.role,
            enforce2fa: row.enforce_2fa,
            ssoRequired: row.sso_required,
            allowedSsoDomains: row.allowed_sso_domains ?? [],
            plan: row.plan ?? "FREE",
          }
        : null;
    },
  });
}

async function hasLinkedSsoIdentity(userId: string): Promise<boolean> {
  const result = await query(`SELECT 1 FROM user_identities WHERE user_id = $1 LIMIT 1`, [userId]);
  return (result.rowCount ?? 0) > 0;
}

/**
 * Workspace security policy, applied to every credential type.
 *
 * JWT: the *session* must satisfy the policy (MFA passed at login, signed in via SSO).
 * PAT: a token cannot do an interactive MFA/SSO step per request, so its *owner* must
 * satisfy it: 2FA enrolled, an SSO identity linked, and an allowed email domain.
 * Without this, a PAT minted before the policy was switched on would keep working.
 */
async function enforceTenantSecurityPolicy(
  req: Request,
  membership: TenantMembershipCacheValue,
): Promise<void> {
  const user = req.user!;
  const isPat = req.auth?.type === "PAT";

  if (membership.enforce2fa) {
    const enrolled = await mfaRepository.isTotpEnabled(user.id);
    if (!enrolled) {
      throw new ForbiddenError(
        "This workspace enforces Multi-Factor Authentication. Enable 2FA to continue.",
        "MFA_SETUP_REQUIRED",
      );
    }
    if (!isPat && req.auth?.mfaVerified !== true) {
      throw new ForbiddenError(
        "This workspace requires a session that completed Multi-Factor Authentication. Sign in again.",
        "MFA_REQUIRED",
      );
    }
  }

  if (membership.ssoRequired) {
    if (isPat) {
      if (!(await hasLinkedSsoIdentity(user.id))) {
        throw new ForbiddenError(
          "This workspace requires Single Sign-On. The token owner has no linked SSO identity.",
          "SSO_REQUIRED",
        );
      }
    } else if (req.auth?.authMethod !== "oidc") {
      throw new ForbiddenError(
        "This workspace requires Single Sign-On (OIDC) authentication.",
        "SSO_REQUIRED",
      );
    }

    if (membership.allowedSsoDomains.length > 0) {
      const emailDomain = user.email.split("@")[1]?.toLowerCase();
      const allowed = membership.allowedSsoDomains.map((d) => d.toLowerCase());
      if (!emailDomain || !allowed.includes(emailDomain)) {
        throw new ForbiddenError(
          "Your email domain is not permitted by this workspace's SSO policy.",
          "SSO_DOMAIN_NOT_ALLOWED",
        );
      }
    }
  }
}

/**
 * Validates that the request contains a valid X-Tenant-ID header
 * and that the authenticated user is an active member of that tenant.
 */
export async function requireTenant(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.user) {
      throw new UnauthorizedError(
        "Authentication required before tenant resolution",
        "AUTH_REQUIRED",
      );
    }

    const tenantHeader = req.headers["x-tenant-id"];
    const rawTenantId = Array.isArray(tenantHeader) ? tenantHeader[0] : tenantHeader;

    // PAT requests are pre-bound to a specific tenant
    if (req.auth?.type === "PAT" && req.tenant) {
      if (rawTenantId && rawTenantId !== req.tenant.id) {
        throw new ForbiddenError(
          "Personal Access Token is not authorized for the requested tenant",
          "TENANT_MISMATCH",
        );
      }

      const patMembership = await loadMembership(req.tenant.id, req.user.id);
      if (!patMembership) {
        throw new UnauthorizedError(
          "The token creator is no longer an active member of this tenant",
          "PAT_TENANT_ACCESS_LOST",
        );
      }
      await enforceTenantSecurityPolicy(req, patMembership);
      req.tenant = { id: req.tenant.id, role: patMembership.role, plan: patMembership.plan };
      const patStore = getRequestContext();
      if (patStore) patStore.tenantRole = patMembership.role;
      return tieredRateLimiter(req, _res, next);
    }

    if (!rawTenantId) {
      throw new BadRequestError("Missing required 'X-Tenant-ID' header", "MISSING_TENANT_HEADER");
    }

    const parseResult = uuidSchema.safeParse(rawTenantId);
    if (!parseResult.success) {
      throw new BadRequestError(
        parseResult.error.errors[0]?.message ?? "Invalid Tenant ID",
        "INVALID_TENANT_ID",
      );
    }

    const tenantId = parseResult.data;

    const membership = await loadMembership(tenantId, req.user.id);

    if (!membership) {
      throw new ForbiddenError(
        "You are not a member of this workspace or tenant does not exist",
        "TENANT_ACCESS_DENIED",
      );
    }

    await enforceTenantSecurityPolicy(req, membership);

    req.tenant = {
      id: tenantId,
      role: membership.role,
      plan: membership.plan,
    };

    const store = getRequestContext();
    if (store) {
      store.tenantId = tenantId;
      store.tenantRole = membership.role;
    }

    await tieredRateLimiter(req, _res, next);
  } catch (error) {
    next(error);
  }
}

/**
 * Enforces role-based access control within the resolved tenant.
 * Can accept minimum required role (hierarchical) or a list of explicitly allowed roles.
 *
 * @param minimumRole Lowest role allowed to perform the action (e.g. "MEMBER" allows MEMBER, ADMIN, OWNER)
 */
export function requireRole(minimumRole: TenantRole) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.tenant) {
      throw new ForbiddenError(
        "Tenant context required before evaluating role permissions",
        "TENANT_CONTEXT_REQUIRED",
      );
    }

    const userRoleRank = ROLE_HIERARCHY[req.tenant.role];
    const requiredRoleRank = ROLE_HIERARCHY[minimumRole];

    if (userRoleRank < requiredRoleRank) {
      throw new ForbiddenError(
        `Insufficient permissions. Requires minimum role of '${minimumRole}', but your role is '${req.tenant.role}'`,
        "INSUFFICIENT_PERMISSIONS",
      );
    }

    next();
  };
}
