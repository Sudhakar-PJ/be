// Target file: 01-saas-api/backend/src/modules/auth/session.repository.ts

import { type PoolClient } from "pg";
import { pool, withTransaction } from "../../config/database";

export interface SessionRecord {
  id: string;
  user_id: string;
  token_hash: string;
  family_id: string;
  is_revoked: boolean;
  expires_at: Date;
  user_agent: string | null;
  ip_address: string | null;
  created_at: Date;
  updated_at: Date;
  device_name: string | null;
  last_active_at: Date;
  auth_method: SessionAuthMethod;
  mfa_verified: boolean;
  authenticated_at: Date;
}

export type SessionAuthMethod = "password" | "oidc";

export interface CreateSessionInput {
  id: string;
  userId: string;
  tokenHash: string;
  familyId: string;
  expiresAt: Date;
  userAgent?: string | null | undefined;
  ipAddress?: string | null | undefined;
  /** How the session family was established. Defaults to "password". */
  authMethod?: SessionAuthMethod | undefined;
  /** Whether the family passed an MFA challenge at login. Defaults to false. */
  mfaVerified?: boolean | undefined;
  /** When the user last actively authenticated. Defaults to now. Rotations pass the parent's. */
  authenticatedAt?: Date | undefined;
}

const SESSION_COLUMNS = `id, user_id, token_hash, family_id, is_revoked, expires_at, user_agent, ip_address,
  created_at, updated_at, auth_method, mfa_verified, authenticated_at`;

function toRevoked(rows: { family_id: string }[]): { count: number; familyIds: string[] } {
  return { count: rows.length, familyIds: [...new Set(rows.map((row) => row.family_id))] };
}

export class SessionRepository {
  /**
   * Looks up a session by the SHA-256 hash of its refresh token.
   */
  async findByTokenHash(tokenHash: string, client?: PoolClient): Promise<SessionRecord | null> {
    const query = `
      SELECT ${SESSION_COLUMNS}
      FROM sessions
      WHERE token_hash = $1
      LIMIT 1;
    `;
    const db = client ?? pool;
    const result = await db.query<SessionRecord>(query, [tokenHash]);
    return result.rows[0] ?? null;
  }

  /**
   * Inserts a new root session (used on initial login).
   */
  async create(input: CreateSessionInput, client?: PoolClient): Promise<SessionRecord> {
    const query = `
      INSERT INTO sessions (
        id, user_id, token_hash, family_id, expires_at, user_agent, ip_address,
        auth_method, mfa_verified, authenticated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      RETURNING ${SESSION_COLUMNS};
    `;
    const db = client ?? pool;
    const values = [
      input.id,
      input.userId,
      input.tokenHash,
      input.familyId,
      input.expiresAt,
      input.userAgent ?? null,
      input.ipAddress ?? null,
      input.authMethod ?? "password",
      input.mfaVerified ?? false,
      input.authenticatedAt ?? new Date(),
    ];
    const result = await db.query<SessionRecord>(query, values);
    const row = result.rows[0];
    if (!row) {
      throw new Error("Failed to create session");
    }
    return row;
  }

  /**
   * Rotates a session atomically within a transaction using conditional update.
   * Returns null if the session was already revoked concurrently (race condition).
   */
  async rotate(
    currentSessionId: string,
    newSessionInput: CreateSessionInput,
    client?: PoolClient,
  ): Promise<SessionRecord | null> {
    const run = async (c: PoolClient): Promise<SessionRecord | null> => {
      // 1. Atomic conditional invalidation (WHERE is_revoked = FALSE)
      const revokeQuery = `
        UPDATE sessions
        SET is_revoked = TRUE, updated_at = CURRENT_TIMESTAMP
        WHERE id = $1 AND is_revoked = FALSE
        RETURNING id;
      `;
      const revokeResult = await c.query(revokeQuery, [currentSessionId]);

      if ((revokeResult.rowCount ?? 0) === 0) {
        // Race condition: another concurrent request already consumed this session!
        return null;
      }

      // 2. Insert child session
      return this.create(newSessionInput, c);
    };

    return client ? run(client) : withTransaction(run);
  }

  /**
   * Nuclear Option: Revokes ALL sessions belonging to a family.
   * Triggered when token reuse (replay attack) is detected.
   */
  async revokeFamily(familyId: string, userId: string, client?: PoolClient): Promise<number> {
    const query = `
      UPDATE sessions
      SET is_revoked = TRUE, updated_at = CURRENT_TIMESTAMP
      WHERE family_id = $1 AND user_id = $2 AND is_revoked = FALSE;
    `;
    const db = client ?? pool;
    const result = await db.query(query, [familyId, userId]);
    return result.rowCount ?? 0;
  }

  /**
   * Revokes a single session by ID.
   */
  async revokeByTokenHash(tokenHash: string, client?: PoolClient): Promise<boolean> {
    const query = `
      UPDATE sessions
      SET is_revoked = TRUE, updated_at = CURRENT_TIMESTAMP
      WHERE token_hash = $1 AND is_revoked = FALSE;
    `;
    const db = client ?? pool;
    const result = await db.query(query, [tokenHash]);
    return (result.rowCount ?? 0) > 0;
  }

  /**
   * Revokes ALL active sessions for a user (used on password reset / password change).
   */
  async revokeAllForUser(userId: string, client?: PoolClient): Promise<number> {
    const db = client ?? pool;
    const result = await db.query(
      `UPDATE sessions
       SET is_revoked = TRUE, updated_at = CURRENT_TIMESTAMP
       WHERE user_id = $1 AND is_revoked = FALSE;`,
      [userId],
    );
    return result.rowCount ?? 0;
  }

  async listActiveForUser(userId: string, client?: PoolClient): Promise<SessionRecord[]> {
    const db = client ?? pool;
    const result = await db.query<SessionRecord>(
      `SELECT id, user_id, token_hash, family_id, is_revoked, expires_at,
              user_agent, ip_address, device_name, last_active_at, created_at, updated_at
       FROM sessions
       WHERE user_id = $1
         AND is_revoked = FALSE
         AND expires_at > CURRENT_TIMESTAMP
       ORDER BY last_active_at DESC;`,
      [userId],
    );
    return result.rows;
  }

  /**
   * Revokes one of the user's active sessions. Returns its family id (the access token's
   * `sid`), so the caller can deny the access tokens minted for it, or null when there was
   * no such active session.
   */
  async revokeByIdForUser(
    sessionId: string,
    userId: string,
    client?: PoolClient,
  ): Promise<{ familyId: string } | null> {
    const db = client ?? pool;
    const result = await db.query<{ family_id: string }>(
      `UPDATE sessions
       SET is_revoked = TRUE, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND user_id = $2 AND is_revoked = FALSE
       RETURNING family_id;`,
      [sessionId, userId],
    );
    const row = result.rows[0];
    return row ? { familyId: row.family_id } : null;
  }

  /**
   * Revokes every active session except the caller's. The caller is identified by its
   * session family (the access token's `sid`), which survives refresh rotations; the
   * refresh token hash is the fallback for tokens minted before `sid` existed.
   */
  async revokeOtherForUser(
    userId: string,
    keep: { familyId?: string; tokenHash?: string },
    client?: PoolClient,
  ): Promise<{ count: number; familyIds: string[] }> {
    const db = client ?? pool;
    if (keep.familyId) {
      const result = await db.query<{ family_id: string }>(
        `UPDATE sessions
         SET is_revoked = TRUE, updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $1 AND is_revoked = FALSE AND family_id <> $2
         RETURNING family_id;`,
        [userId, keep.familyId],
      );
      return toRevoked(result.rows);
    }
    const currentTokenHash = keep.tokenHash;
    if (currentTokenHash) {
      const result = await db.query<{ family_id: string }>(
        `UPDATE sessions
         SET is_revoked = TRUE, updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $1 AND is_revoked = FALSE AND token_hash <> $2
         RETURNING family_id;`,
        [userId, currentTokenHash],
      );
      return toRevoked(result.rows);
    }

    const result = await db.query<{ family_id: string }>(
      `UPDATE sessions
       SET is_revoked = TRUE, updated_at = CURRENT_TIMESTAMP
       WHERE user_id = $1 AND is_revoked = FALSE
       RETURNING family_id;`,
      [userId],
    );
    return toRevoked(result.rows);
  }
}

export const sessionRepository = new SessionRepository();
