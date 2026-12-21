import { type PoolClient } from "pg";
import { pool } from "../../config/database";

export type AuthTokenType = "EMAIL_VERIFICATION" | "PASSWORD_RESET" | "EMAIL_CHANGE";

export interface AuthTokenRecord {
  id: string;
  user_id: string;
  token_hash: string;
  type: AuthTokenType;
  expires_at: Date;
  used_at: Date | null;
  created_at: Date;
}

export interface CreateAuthTokenInput {
  id: string;
  userId: string;
  tokenHash: string;
  type: AuthTokenType;
  expiresAt: Date;
  /** EMAIL_CHANGE only: the address the link was sent to. */
  newEmail?: string | undefined;
}

export class AuthTokenRepository {
  async invalidateActiveForUser(
    userId: string,
    type: AuthTokenType,
    client?: PoolClient,
  ): Promise<void> {
    const db = client ?? pool;
    await db.query(
      `UPDATE auth_tokens
       SET used_at = CURRENT_TIMESTAMP
       WHERE user_id = $1 AND type = $2 AND used_at IS NULL;`,
      [userId, type],
    );
  }

  async create(input: CreateAuthTokenInput, client?: PoolClient): Promise<AuthTokenRecord> {
    const db = client ?? pool;
    const result = await db.query<AuthTokenRecord>(
      `INSERT INTO auth_tokens (id, user_id, token_hash, type, expires_at, new_email)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, user_id, token_hash, type, expires_at, used_at, created_at;`,
      [
        input.id,
        input.userId,
        input.tokenHash,
        input.type,
        input.expiresAt,
        input.newEmail ?? null,
      ],
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error("Failed to create auth token record");
    }
    return row;
  }

  /**
   * Atomically consumes a valid, unexpired, unused token (single-use race safe).
   */
  async consumeToken(
    tokenHash: string,
    type: AuthTokenType,
    client?: PoolClient,
  ): Promise<{ id: string; user_id: string; new_email: string | null } | null> {
    const db = client ?? pool;
    const result = await db.query<{ id: string; user_id: string; new_email: string | null }>(
      `UPDATE auth_tokens
       SET used_at = CURRENT_TIMESTAMP
       WHERE token_hash = $1
         AND type = $2
         AND used_at IS NULL
         AND expires_at > CURRENT_TIMESTAMP
       RETURNING id, user_id, new_email;`,
      [tokenHash, type],
    );
    return result.rows[0] ?? null;
  }
}

export const authTokenRepository = new AuthTokenRepository();
