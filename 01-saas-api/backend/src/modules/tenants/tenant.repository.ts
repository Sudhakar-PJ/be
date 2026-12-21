import { type PoolClient } from "pg";
import {
  pool,
  setSystemTenantContext,
  withTenantTransaction,
  withTransaction,
} from "../../config/database";
import {
  deleteUserProjectMembershipsInCurrentTenant,
  listUserPatHashesInCurrentTenant,
  revokeUserPatsInCurrentTenant,
} from "../../services/user-access.service";
import { type TenantRole } from "../../types/express";

/**
 * Runs inside a repository method's own transaction, only when the change happened.
 * Used to write the audit intent atomically with the change it records.
 */
export type OnChanged<T = void> = (client: PoolClient, info: T) => Promise<void>;

export interface TenantRecord {
  id: string;
  name: string;
  slug: string;
  avatar_url: string | null;
  enforce_2fa: boolean;
  sso_required: boolean;
  allowed_sso_domains: string[];
  members_can_create_tokens: boolean;
  deleted_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface TenantWithRoleRecord extends TenantRecord {
  role: TenantRole;
}

export interface TenantSummaryRecord extends TenantRecord {
  member_count: number;
  project_count: number;
}

export interface TenantMemberDetailRecord {
  user_id: string;
  email: string;
  full_name: string;
  role: TenantRole;
  created_at: Date;
}

export interface InvitationRecord {
  id: string;
  tenant_id: string;
  email: string;
  role: "ADMIN" | "MEMBER" | "VIEWER";
  token_hash: string;
  invited_by: string | null;
  status: "PENDING" | "ACCEPTED" | "EXPIRED" | "REVOKED";
  expires_at: Date;
  created_at: Date;
  updated_at: Date;
}

export interface ResolvedInvitationRecord {
  id: string;
  tenant_id: string;
  tenant_name: string;
  email: string;
  role: "ADMIN" | "MEMBER" | "VIEWER";
  status: "PENDING" | "ACCEPTED" | "EXPIRED" | "REVOKED";
  expires_at: Date;
  inviter_name: string | null;
}

export class TenantRepository {
  async createWorkspace(
    input: {
      id: string;
      name: string;
      slug: string;
      avatarUrl?: string | undefined;
      ownerUserId: string;
    },
    client?: PoolClient,
  ): Promise<TenantRecord> {
    const run = async (c: PoolClient): Promise<TenantRecord> => {
      const tenantRes = await c.query<TenantRecord>(
        `INSERT INTO tenants (id, name, slug, avatar_url)
         VALUES ($1, $2, $3, $4)
         RETURNING id, name, slug, avatar_url, enforce_2fa, sso_required, allowed_sso_domains, members_can_create_tokens, deleted_at, created_at, updated_at;`,
        [input.id, input.name, input.slug.toLowerCase(), input.avatarUrl ?? null],
      );
      const tenant = tenantRes.rows[0];
      if (!tenant) {
        throw new Error("Failed to create tenant workspace");
      }

      await c.query(
        `INSERT INTO tenant_members (tenant_id, user_id, role)
         VALUES ($1, $2, 'OWNER');`,
        [tenant.id, input.ownerUserId],
      );

      return tenant;
    };

    return client ? run(client) : withTransaction(run);
  }

  async listForUser(userId: string): Promise<TenantWithRoleRecord[]> {
    const result = await pool.query<TenantWithRoleRecord>(
      `SELECT t.id, t.name, t.slug, t.avatar_url, t.enforce_2fa, t.sso_required, t.allowed_sso_domains, t.members_can_create_tokens,
              t.deleted_at, t.created_at, t.updated_at, tm.role
       FROM tenants t
       JOIN tenant_members tm ON tm.tenant_id = t.id
       WHERE tm.user_id = $1 AND t.deleted_at IS NULL
       ORDER BY t.created_at DESC;`,
      [userId],
    );
    return result.rows;
  }

  async getSummary(tenantId: string): Promise<TenantSummaryRecord | null> {
    // projects is under FORCE RLS: counted outside a tenant context it is always 0.
    const result = await withTenantTransaction(tenantId, (client) =>
      client.query<TenantSummaryRecord>(
        `SELECT t.id, t.name, t.slug, t.avatar_url, t.enforce_2fa, t.sso_required, t.allowed_sso_domains, t.members_can_create_tokens,
              t.deleted_at, t.created_at, t.updated_at,
              (SELECT COUNT(*)::int FROM tenant_members tm WHERE tm.tenant_id = t.id) AS member_count,
              (SELECT COUNT(*)::int FROM projects p
                WHERE p.tenant_id = t.id AND p.deleted_at IS NULL) AS project_count
       FROM tenants t
       WHERE t.id = $1 AND t.deleted_at IS NULL
       LIMIT 1;`,
        [tenantId],
      ),
    );
    return result.rows[0] ?? null;
  }

  async updateTenant(
    tenantId: string,
    input: {
      name?: string | undefined;
      slug?: string | undefined;
      avatarUrl?: string | null | undefined;
    },
    onChanged?: OnChanged<TenantRecord>,
  ): Promise<TenantRecord | null> {
    const sets: string[] = [];
    const values: unknown[] = [tenantId];
    let idx = 2;

    if (input.name !== undefined) {
      sets.push(`name = $${idx++}`);
      values.push(input.name);
    }
    if (input.slug !== undefined) {
      sets.push(`slug = $${idx++}`);
      values.push(input.slug.toLowerCase());
    }
    if (input.avatarUrl !== undefined) {
      sets.push(`avatar_url = $${idx++}`);
      values.push(input.avatarUrl);
    }

    if (sets.length === 0) {
      const existing = await pool.query<TenantRecord>(
        `SELECT id, name, slug, avatar_url, enforce_2fa, sso_required, allowed_sso_domains, members_can_create_tokens, deleted_at, created_at, updated_at
         FROM tenants WHERE id = $1 AND deleted_at IS NULL LIMIT 1;`,
        [tenantId],
      );
      return existing.rows[0] ?? null;
    }

    sets.push("updated_at = CURRENT_TIMESTAMP");
    return withTransaction(async (client) => {
      const result = await client.query<TenantRecord>(
        `UPDATE tenants
         SET ${sets.join(", ")}
         WHERE id = $1 AND deleted_at IS NULL
         RETURNING id, name, slug, avatar_url, enforce_2fa, sso_required, allowed_sso_domains, members_can_create_tokens, deleted_at, created_at, updated_at;`,
        values,
      );
      const row = result.rows[0] ?? null;
      if (row && onChanged) await onChanged(client, row);
      return row;
    });
  }

  async updateSecurityPolicy(
    tenantId: string,
    changes: {
      enforce2fa?: boolean | undefined;
      ssoRequired?: boolean | undefined;
      allowedSsoDomains?: string[] | undefined;
      membersCanCreateTokens?: boolean | undefined;
    },
    onChanged: (client: PoolClient, before: TenantRecord, after: TenantRecord) => Promise<void>,
  ): Promise<TenantRecord | null> {
    return withTransaction(async (client) => {
      const current = await client.query<TenantRecord>(
        `SELECT id, name, slug, avatar_url, enforce_2fa, sso_required, allowed_sso_domains, members_can_create_tokens, deleted_at, created_at, updated_at
         FROM tenants WHERE id = $1 AND deleted_at IS NULL
         FOR UPDATE;`,
        [tenantId],
      );
      const before = current.rows[0];
      if (!before) return null;
      const result = await client.query<TenantRecord>(
        `UPDATE tenants
         SET enforce_2fa = COALESCE($2, enforce_2fa),
             sso_required = COALESCE($3, sso_required),
             allowed_sso_domains = COALESCE($4::text[], allowed_sso_domains),
             members_can_create_tokens = COALESCE($5, members_can_create_tokens),
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $1
         RETURNING id, name, slug, avatar_url, enforce_2fa, sso_required, allowed_sso_domains, members_can_create_tokens, deleted_at, created_at, updated_at;`,
        [
          tenantId,
          changes.enforce2fa ?? null,
          changes.ssoRequired ?? null,
          changes.allowedSsoDomains ?? null,
          changes.membersCanCreateTokens ?? null,
        ],
      );
      const after = result.rows[0]!;
      await onChanged(client, before, after);
      return after;
    });
  }

  async listMemberIds(tenantId: string): Promise<string[]> {
    const result = await pool.query<{ user_id: string }>(
      `SELECT user_id FROM tenant_members WHERE tenant_id = $1;`,
      [tenantId],
    );
    return result.rows.map((row) => row.user_id);
  }

  async listMembers(tenantId: string): Promise<TenantMemberDetailRecord[]> {
    const result = await pool.query<TenantMemberDetailRecord>(
      `SELECT tm.user_id, u.email, u.full_name, tm.role, tm.created_at
       FROM tenant_members tm
       JOIN users u ON u.id = tm.user_id
       WHERE tm.tenant_id = $1
       ORDER BY tm.created_at ASC;`,
      [tenantId],
    );
    return result.rows;
  }

  async createInvitation(
    tenantId: string,
    input: {
      id: string;
      email: string;
      role: "ADMIN" | "MEMBER" | "VIEWER";
      tokenHash: string;
      invitedBy: string;
      expiresAt: Date;
    },
    onChanged?: OnChanged<InvitationRecord>,
  ): Promise<InvitationRecord | "ALREADY_MEMBER" | "ALREADY_PENDING"> {
    const email = input.email.toLowerCase();
    return withTenantTransaction(tenantId, async (client) => {
      const member = await client.query(
        `SELECT 1
         FROM tenant_members tm
         JOIN users u ON u.id = tm.user_id
         WHERE tm.tenant_id = $1 AND lower(u.email) = $2
         LIMIT 1;`,
        [tenantId, email],
      );
      if ((member.rowCount ?? 0) > 0) return "ALREADY_MEMBER";

      // Nothing else marks invitations EXPIRED, and the unique index on pending
      // (tenant_id, email) would otherwise refuse a new invitation for 30 days.
      await client.query(
        `UPDATE tenant_invitations
         SET status = 'EXPIRED', updated_at = CURRENT_TIMESTAMP
         WHERE tenant_id = $1 AND LOWER(email) = $2 AND status = 'PENDING'
           AND expires_at <= CURRENT_TIMESTAMP;`,
        [tenantId, email],
      );

      const pending = await client.query(
        `SELECT 1 FROM tenant_invitations
         WHERE tenant_id = $1 AND LOWER(email) = $2 AND status = 'PENDING'
         LIMIT 1;`,
        [tenantId, email],
      );
      if ((pending.rowCount ?? 0) > 0) return "ALREADY_PENDING";

      const result = await client.query<InvitationRecord>(
        `INSERT INTO tenant_invitations (id, tenant_id, email, role, token_hash, invited_by, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, tenant_id, email, role, token_hash, invited_by, status, expires_at, created_at, updated_at;`,
        [input.id, tenantId, email, input.role, input.tokenHash, input.invitedBy, input.expiresAt],
      );
      const row = result.rows[0];
      if (!row) throw new Error("Failed to create invitation");
      if (onChanged) await onChanged(client, row);
      return row;
    });
  }

  /**
   * What the worker needs to email an invitation: only returns it while it is still pending
   * and unexpired, so revoked, accepted, expired or deleted invitations are never emailed.
   */
  async findPendingInvitationForEmail(
    tenantId: string,
    invitationId: string,
  ): Promise<{
    email: string;
    role: InvitationRecord["role"];
    expires_at: Date;
    workspace_name: string;
    inviter_name: string | null;
  } | null> {
    return withTenantTransaction(tenantId, async (client) => {
      const result = await client.query<{
        email: string;
        role: InvitationRecord["role"];
        expires_at: Date;
        workspace_name: string;
        inviter_name: string | null;
      }>(
        `SELECT i.email, i.role, i.expires_at, t.name AS workspace_name, u.full_name AS inviter_name
         FROM tenant_invitations i
         JOIN tenants t ON t.id = i.tenant_id
         LEFT JOIN users u ON u.id = i.invited_by
         WHERE i.tenant_id = $1 AND i.id = $2
           AND i.status = 'PENDING' AND i.expires_at > CURRENT_TIMESTAMP;`,
        [tenantId, invitationId],
      );
      return result.rows[0] ?? null;
    });
  }

  async listPendingInvitations(tenantId: string): Promise<InvitationRecord[]> {
    return withTenantTransaction(tenantId, async (client) => {
      const result = await client.query<InvitationRecord>(
        `SELECT id, tenant_id, email, role, token_hash, invited_by, status, expires_at, created_at, updated_at
         FROM tenant_invitations
         WHERE tenant_id = $1 AND status = 'PENDING' AND expires_at > CURRENT_TIMESTAMP
         ORDER BY created_at DESC;`,
        [tenantId],
      );
      return result.rows;
    });
  }

  async revokeInvitation(
    tenantId: string,
    inviteId: string,
    onChanged?: OnChanged<{ email: string; role: string }>,
  ): Promise<boolean> {
    return withTenantTransaction(tenantId, async (client) => {
      const result = await client.query<{ email: string; role: string }>(
        `UPDATE tenant_invitations
         SET status = 'REVOKED', updated_at = CURRENT_TIMESTAMP
         WHERE id = $1 AND tenant_id = $2 AND status = 'PENDING'
         RETURNING email, role;`,
        [inviteId, tenantId],
      );
      const row = result.rows[0];
      if (!row) return false;
      if (onChanged) await onChanged(client, row);
      return true;
    });
  }

  /**
   * A new token and a fresh expiry for a pending invitation (expired ones included): the
   * old link stops working. Null when it isn't pending (accepted, revoked, gone).
   */
  async resendInvitation(
    tenantId: string,
    inviteId: string,
    input: { tokenHash: string; expiresAt: Date },
    onChanged?: OnChanged<InvitationRecord>,
  ): Promise<InvitationRecord | null> {
    return withTenantTransaction(tenantId, async (client) => {
      const result = await client.query<InvitationRecord>(
        `UPDATE tenant_invitations
         SET token_hash = $3, expires_at = $4, updated_at = CURRENT_TIMESTAMP
         WHERE id = $1 AND tenant_id = $2 AND status = 'PENDING'
         RETURNING id, tenant_id, email, role, token_hash, invited_by, status, expires_at, created_at, updated_at;`,
        [inviteId, tenantId, input.tokenHash, input.expiresAt],
      );
      const row = result.rows[0];
      if (!row) return null;
      if (onChanged) await onChanged(client, row);
      return row;
    });
  }

  async resolveInvitationByHash(tokenHash: string): Promise<ResolvedInvitationRecord | null> {
    const result = await pool.query<ResolvedInvitationRecord>(
      `SELECT id, tenant_id, tenant_name, email, role, status, expires_at, inviter_name
       FROM resolve_invitation_by_hash($1);`,
      [tokenHash],
    );
    return result.rows[0] ?? null;
  }

  /**
   * Marks the invitation accepted and adds the membership. Returns null if the invitation
   * was no longer pending; otherwise the user's effective role. An existing member keeps
   * their current role (`joined: false`), so callers must not audit it as a new join.
   */
  async acceptInvitation(
    inviteId: string,
    tenantId: string,
    userId: string,
    role: "ADMIN" | "MEMBER" | "VIEWER",
    onChanged?: OnChanged<{ joined: boolean; role: TenantRole }>,
  ): Promise<{ joined: boolean; role: TenantRole } | null> {
    return withTenantTransaction(tenantId, async (client) => {
      const updateRes = await client.query(
        `UPDATE tenant_invitations
         SET status = 'ACCEPTED', updated_at = CURRENT_TIMESTAMP
         WHERE id = $1 AND tenant_id = $2 AND status = 'PENDING' AND expires_at > CURRENT_TIMESTAMP
         RETURNING id;`,
        [inviteId, tenantId],
      );
      if ((updateRes.rowCount ?? 0) === 0) {
        return null;
      }

      const inserted = await client.query(
        `INSERT INTO tenant_members (tenant_id, user_id, role)
         VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, user_id) DO NOTHING
         RETURNING role;`,
        [tenantId, userId, role],
      );
      let result: { joined: boolean; role: TenantRole };
      if ((inserted.rowCount ?? 0) > 0) {
        result = { joined: true, role };
      } else {
        const existing = await client.query<{ role: TenantRole }>(
          `SELECT role FROM tenant_members WHERE tenant_id = $1 AND user_id = $2;`,
          [tenantId, userId],
        );
        result = { joined: false, role: existing.rows[0]?.role ?? role };
      }
      if (onChanged) await onChanged(client, result);
      return result;
    });
  }

  async updateMemberRole(
    tenantId: string,
    targetUserId: string,
    newRole: TenantRole,
    onChanged?: OnChanged<{ previousRole: TenantRole }>,
  ): Promise<"OK" | "NOT_FOUND" | "LAST_OWNER"> {
    return withTransaction(async (client) => {
      await client.query(`SELECT id FROM tenants WHERE id = $1 FOR UPDATE;`, [tenantId]);

      const memberRes = await client.query<{ role: TenantRole }>(
        `SELECT role FROM tenant_members WHERE tenant_id = $1 AND user_id = $2 FOR UPDATE;`,
        [tenantId, targetUserId],
      );
      const existing = memberRes.rows[0];
      if (!existing) return "NOT_FOUND";

      if (existing.role === "OWNER" && newRole !== "OWNER") {
        const countRes = await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM tenant_members WHERE tenant_id = $1 AND role = 'OWNER';`,
          [tenantId],
        );
        if ((countRes.rows[0]?.cnt ?? 0) <= 1) {
          return "LAST_OWNER";
        }
      }

      await client.query(
        `UPDATE tenant_members SET role = $3 WHERE tenant_id = $1 AND user_id = $2;`,
        [tenantId, targetUserId, newRole],
      );
      if (onChanged) await onChanged(client, { previousRole: existing.role });
      return "OK";
    });
  }

  async removeMember(
    tenantId: string,
    targetUserId: string,
    onChanged?: OnChanged<{ previousRole: TenantRole; revokedPats: number }>,
  ): Promise<
    { outcome: "OK"; patTokenHashes: string[] } | { outcome: "NOT_FOUND" | "LAST_OWNER" }
  > {
    return withTransaction(async (client) => {
      await client.query(`SELECT id FROM tenants WHERE id = $1 FOR UPDATE;`, [tenantId]);

      const memberRes = await client.query<{ role: TenantRole }>(
        `SELECT role FROM tenant_members WHERE tenant_id = $1 AND user_id = $2 FOR UPDATE;`,
        [tenantId, targetUserId],
      );
      const existing = memberRes.rows[0];
      if (!existing) return { outcome: "NOT_FOUND" as const };

      if (existing.role === "OWNER") {
        const countRes = await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM tenant_members WHERE tenant_id = $1 AND role = 'OWNER';`,
          [tenantId],
        );
        if ((countRes.rows[0]?.cnt ?? 0) <= 1) {
          return { outcome: "LAST_OWNER" as const };
        }
      }

      await client.query(`DELETE FROM tenant_members WHERE tenant_id = $1 AND user_id = $2;`, [
        tenantId,
        targetUserId,
      ]);

      // A removed member must lose project-level grants and API tokens in this tenant
      // too; both tables are under FORCE RLS, so set the tenant context first.
      await setSystemTenantContext(client, tenantId);
      await deleteUserProjectMembershipsInCurrentTenant(client, tenantId, targetUserId);
      const patTokenHashes = await revokeUserPatsInCurrentTenant(client, tenantId, targetUserId);
      if (onChanged) {
        await onChanged(client, {
          previousRole: existing.role,
          revokedPats: patTokenHashes.length,
        });
      }
      return { outcome: "OK" as const, patTokenHashes };
    });
  }

  /** Token hashes of a member's PATs in this tenant (for cache invalidation). */
  async listMemberPatHashes(tenantId: string, userId: string): Promise<string[]> {
    return withTenantTransaction(tenantId, (client) =>
      listUserPatHashesInCurrentTenant(client, tenantId, userId),
    );
  }

  async transferOwnership(
    tenantId: string,
    currentOwnerId: string,
    newOwnerId: string,
    onChanged?: OnChanged,
  ): Promise<"OK" | "TARGET_NOT_MEMBER"> {
    return withTransaction(async (client) => {
      await client.query(`SELECT id FROM tenants WHERE id = $1 FOR UPDATE;`, [tenantId]);

      const targetRes = await client.query<{ role: TenantRole }>(
        `SELECT role FROM tenant_members WHERE tenant_id = $1 AND user_id = $2 FOR UPDATE;`,
        [tenantId, newOwnerId],
      );
      if (!targetRes.rows[0]) return "TARGET_NOT_MEMBER";

      await client.query(
        `UPDATE tenant_members SET role = 'OWNER' WHERE tenant_id = $1 AND user_id = $2;`,
        [tenantId, newOwnerId],
      );
      await client.query(
        `UPDATE tenant_members SET role = 'ADMIN' WHERE tenant_id = $1 AND user_id = $2;`,
        [tenantId, currentOwnerId],
      );
      if (onChanged) await onChanged(client, undefined);
      return "OK";
    });
  }
}

export const tenantRepository = new TenantRepository();
