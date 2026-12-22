import { type PoolClient } from "pg";
import { pool } from "../../config/database";

export interface UserRecord {
  id: string;
  email: string;
  password_hash: string | null;
  full_name: string;
  is_verified: boolean;
  timezone: string;
  locale: string;
  avatar_url: string | null;
  created_at: Date;
  updated_at: Date;
}

/** Account state shown alongside the profile (two-step verification, pending email). */
export interface UserAccountStatus {
  mfaEnabled: boolean;
  /** Unused backup codes; null while two-step verification is off. */
  backupCodesRemaining: number | null;
  /** The address of an unexpired, unused email-change link, if any. */
  pendingEmail: string | null;
}

export interface CreateUserInput {
  id: string;
  email: string;
  password_hash: string;
  full_name: string;
}

export class UserRepository {
  /**
   * Finds a user by email using the lowercase index.
   */
  async findByEmail(email: string, client?: PoolClient): Promise<UserRecord | null> {
    const query = `
      SELECT id, email, password_hash, full_name, is_verified, created_at, updated_at, timezone, locale, avatar_url
      FROM users
      WHERE LOWER(email) = LOWER($1)
      LIMIT 1;
    `;
    const db = client ?? pool;
    const result = await db.query<UserRecord>(query, [email]);
    return result.rows[0] ?? null;
  }

  /**
   * Finds a user by primary key UUID.
   */
  async findById(id: string, client?: PoolClient): Promise<UserRecord | null> {
    const query = `
      SELECT id, email, password_hash, full_name, is_verified, created_at, updated_at, timezone, locale, avatar_url
      FROM users
      WHERE id = $1
      LIMIT 1;
    `;
    const db = client ?? pool;
    const result = await db.query<UserRecord>(query, [id]);
    return result.rows[0] ?? null;
  }

  /**
   * Two-step verification state and any pending email change, in one round trip.
   */
  async getAccountStatus(userId: string, client?: PoolClient): Promise<UserAccountStatus> {
    const db = client ?? pool;
    const result = await db.query<{
      mfa_enabled: boolean;
      backup_codes_remaining: number;
      pending_email: string | null;
    }>(
      `SELECT
         COALESCE(
           (SELECT totp_enabled FROM user_mfa_settings WHERE user_id = $1), FALSE
         ) AS mfa_enabled,
         (SELECT COUNT(*)::int FROM user_backup_codes
          WHERE user_id = $1 AND used_at IS NULL) AS backup_codes_remaining,
         (SELECT new_email FROM auth_tokens
          WHERE user_id = $1
            AND type = 'EMAIL_CHANGE'
            AND used_at IS NULL
            AND expires_at > CURRENT_TIMESTAMP
          ORDER BY created_at DESC
          LIMIT 1) AS pending_email;`,
      [userId],
    );
    const row = result.rows[0];
    const mfaEnabled = row?.mfa_enabled === true;
    return {
      mfaEnabled,
      backupCodesRemaining: mfaEnabled ? (row?.backup_codes_remaining ?? 0) : null,
      pendingEmail: row?.pending_email ?? null,
    };
  }

  /**
   * Inserts a new user record into PostgreSQL.
   */
  async create(input: CreateUserInput, client?: PoolClient): Promise<UserRecord> {
    const query = `
      INSERT INTO users (id, email, password_hash, full_name)
      VALUES ($1, $2, $3, $4)
      RETURNING id, email, password_hash, full_name, is_verified, created_at, updated_at, timezone, locale, avatar_url;
    `;
    const db = client ?? pool;
    const values = [input.id, input.email.toLowerCase(), input.password_hash, input.full_name];

    const result = await db.query<UserRecord>(query, values);
    const row = result.rows[0];

    if (!row) {
      throw new Error("Failed to insert user record into PostgreSQL");
    }

    return row;
  }

  async createOidcUser(
    input: { id: string; email: string; fullName: string; isVerified: boolean },
    client?: PoolClient,
  ): Promise<UserRecord> {
    const db = client ?? pool;
    const result = await db.query<UserRecord>(
      `INSERT INTO users (id, email, password_hash, full_name, is_verified)
       VALUES ($1, $2, NULL, $3, $4)
       RETURNING id, email, password_hash, full_name, is_verified, created_at, updated_at, timezone, locale, avatar_url;`,
      [input.id, input.email.toLowerCase(), input.fullName, input.isVerified],
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error("Failed to insert OIDC user record");
    }
    return row;
  }

  async updateProfile(
    userId: string,
    input: {
      fullName?: string | undefined;
      timezone?: string | undefined;
      locale?: string | undefined;
      avatarUrl?: string | null | undefined;
    },
    client?: PoolClient,
  ): Promise<UserRecord | null> {
    const sets: string[] = [];
    const values: unknown[] = [userId];
    let idx = 2;

    if (input.fullName !== undefined) {
      sets.push(`full_name = $${idx++}`);
      values.push(input.fullName);
    }
    if (input.timezone !== undefined) {
      sets.push(`timezone = $${idx++}`);
      values.push(input.timezone);
    }
    if (input.locale !== undefined) {
      sets.push(`locale = $${idx++}`);
      values.push(input.locale);
    }
    if (input.avatarUrl !== undefined) {
      sets.push(`avatar_url = $${idx++}`);
      values.push(input.avatarUrl);
    }

    if (sets.length === 0) {
      return this.findById(userId, client);
    }

    sets.push("updated_at = CURRENT_TIMESTAMP");
    const db = client ?? pool;
    const result = await db.query<UserRecord>(
      `UPDATE users
       SET ${sets.join(", ")}
       WHERE id = $1
       RETURNING id, email, password_hash, full_name, is_verified, timezone, locale, avatar_url, created_at, updated_at;`,
      values,
    );
    return result.rows[0] ?? null;
  }

  async markVerified(userId: string, client?: PoolClient): Promise<void> {
    const db = client ?? pool;
    await db.query(
      `UPDATE users
       SET is_verified = TRUE, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1;`,
      [userId],
    );
  }

  /**
   * Removes the password credential. Used when an SSO login takes over an unverified
   * account: whoever registered it with that password never proved they own the email.
   */
  async clearPasswordHash(userId: string, client?: PoolClient): Promise<void> {
    const db = client ?? pool;
    await db.query(
      `UPDATE users
       SET password_hash = NULL, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1;`,
      [userId],
    );
  }

  async updatePasswordHash(
    userId: string,
    passwordHash: string,
    client?: PoolClient,
  ): Promise<void> {
    const db = client ?? pool;
    await db.query(
      `UPDATE users
       SET password_hash = $2, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1;`,
      [userId, passwordHash],
    );
  }
}

export const userRepository = new UserRepository();
