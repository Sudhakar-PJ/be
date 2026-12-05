import { type PoolClient } from "pg";
import { setSystemTenantContext } from "../config/database";
import { invalidateCache, patCacheKey, tenantMembershipCacheKey } from "../lib/cache";

/**
 * Cross-tenant cleanup of a user's tenant-scoped credentials and memberships.
 *
 * Why this exists: `personal_access_tokens` and `project_members` are under FORCE
 * RLS keyed on `app.current_tenant`. A plain `DELETE ... WHERE user_id = $1` inside
 * `withTransaction` (no tenant set) silently matches ZERO rows. These helpers set
 * the tenant context per tenant inside the caller's transaction so the work stays
 * atomic, and return what the caller must invalidate in Redis *after* COMMIT.
 */
export interface UserAccessCleanupResult {
  tenantIds: string[];
  patTokenHashes: string[];
}

async function listMemberTenantIds(client: PoolClient, userId: string): Promise<string[]> {
  // tenant_members is not under RLS, so this sees every workspace the user belongs to.
  const res = await client.query<{ tenant_id: string }>(
    `SELECT tenant_id FROM tenant_members WHERE user_id = $1`,
    [userId],
  );
  return res.rows.map((r) => r.tenant_id);
}

/**
 * Revokes (soft) every active PAT the user holds in one tenant.
 * Expects the caller's transaction to already have that tenant's RLS context.
 */
export async function revokeUserPatsInCurrentTenant(
  client: PoolClient,
  tenantId: string,
  userId: string,
): Promise<string[]> {
  const res = await client.query<{ token_hash: string }>(
    `UPDATE personal_access_tokens
     SET revoked_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL
     RETURNING token_hash`,
    [tenantId, userId],
  );
  return res.rows.map((r) => r.token_hash);
}

/**
 * Removes the user's project-level memberships in one tenant.
 * Expects the caller's transaction to already have that tenant's RLS context.
 */
export async function deleteUserProjectMembershipsInCurrentTenant(
  client: PoolClient,
  tenantId: string,
  userId: string,
): Promise<void> {
  await client.query(`DELETE FROM project_members WHERE tenant_id = $1 AND user_id = $2`, [
    tenantId,
    userId,
  ]);
}

/**
 * Lists the hashes of the user's PATs in one tenant (to drop cached lookups after a
 * role change). Expects the caller's transaction to have that tenant's RLS context.
 */
export async function listUserPatHashesInCurrentTenant(
  client: PoolClient,
  tenantId: string,
  userId: string,
): Promise<string[]> {
  const res = await client.query<{ token_hash: string }>(
    `SELECT token_hash FROM personal_access_tokens WHERE tenant_id = $1 AND user_id = $2`,
    [tenantId, userId],
  );
  return res.rows.map((r) => r.token_hash);
}

/**
 * Revokes every PAT the user holds in every workspace they belong to.
 * Memberships are left intact (used when an account is re-secured, e.g. an OIDC
 * owner reclaiming an unverified account).
 */
export async function revokeUserPatsAcrossTenants(
  client: PoolClient,
  userId: string,
): Promise<UserAccessCleanupResult> {
  const tenantIds = await listMemberTenantIds(client, userId);
  const patTokenHashes: string[] = [];

  for (const tenantId of tenantIds) {
    await setSystemTenantContext(client, tenantId);
    patTokenHashes.push(...(await revokeUserPatsInCurrentTenant(client, tenantId, userId)));
  }

  return { tenantIds, patTokenHashes };
}

/**
 * Hard-deletes the user's PATs and project memberships in every workspace they
 * belong to (GDPR erasure). Call BEFORE deleting tenant_members rows, because the
 * tenant list is derived from them.
 */
export async function purgeUserTenantDataAcrossTenants(
  client: PoolClient,
  userId: string,
): Promise<UserAccessCleanupResult> {
  const tenantIds = await listMemberTenantIds(client, userId);
  const patTokenHashes: string[] = [];

  for (const tenantId of tenantIds) {
    await setSystemTenantContext(client, tenantId);
    const deleted = await client.query<{ token_hash: string }>(
      `DELETE FROM personal_access_tokens WHERE tenant_id = $1 AND user_id = $2
       RETURNING token_hash`,
      [tenantId, userId],
    );
    patTokenHashes.push(...deleted.rows.map((r) => r.token_hash));
    await deleteUserProjectMembershipsInCurrentTenant(client, tenantId, userId);
  }

  return { tenantIds, patTokenHashes };
}

/** Drops cached PAT lookups and tenant-membership lookups. Call after COMMIT. */
export async function invalidateUserAccessCaches(
  userId: string,
  result: UserAccessCleanupResult,
): Promise<void> {
  await Promise.all([
    ...result.patTokenHashes.map((hash) => invalidateCache(patCacheKey(hash))),
    ...result.tenantIds.map((tenantId) =>
      invalidateCache(tenantMembershipCacheKey(tenantId, userId)),
    ),
  ]);
}
