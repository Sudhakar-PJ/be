import { type PoolClient } from "pg";
import { uuidv7 } from "uuidv7";
import { pool, withTransaction } from "../../config/database";

export interface UserMfaSettingsRecord {
  user_id: string;
  totp_enabled: boolean;
  totp_secret_encrypted: string | null;
  created_at: Date;
  updated_at: Date;
}

export class MfaRepository {
  async getSettings(userId: string, client?: PoolClient): Promise<UserMfaSettingsRecord | null> {
    const db = client ?? pool;
    const result = await db.query<UserMfaSettingsRecord>(
      `SELECT user_id, totp_enabled, totp_secret_encrypted, created_at, updated_at
       FROM user_mfa_settings
       WHERE user_id = $1
       LIMIT 1;`,
      [userId],
    );
    return result.rows[0] ?? null;
  }

  async isTotpEnabled(userId: string, client?: PoolClient): Promise<boolean> {
    const db = client ?? pool;
    const result = await db.query<{ totp_enabled: boolean }>(
      `SELECT totp_enabled FROM user_mfa_settings WHERE user_id = $1 LIMIT 1;`,
      [userId],
    );
    return result.rows[0]?.totp_enabled === true;
  }

  async upsertSetupSecret(
    userId: string,
    encryptedSecret: string,
    client?: PoolClient,
  ): Promise<void> {
    const db = client ?? pool;
    await db.query(
      `INSERT INTO user_mfa_settings (user_id, totp_enabled, totp_secret_encrypted)
       VALUES ($1, FALSE, $2)
       ON CONFLICT (user_id) DO UPDATE
       SET totp_secret_encrypted = EXCLUDED.totp_secret_encrypted,
           updated_at = CURRENT_TIMESTAMP;`,
      [userId, encryptedSecret],
    );
  }

  async enableTotp(userId: string, client?: PoolClient): Promise<void> {
    const db = client ?? pool;
    await db.query(
      `UPDATE user_mfa_settings
       SET totp_enabled = TRUE, updated_at = CURRENT_TIMESTAMP
       WHERE user_id = $1;`,
      [userId],
    );
  }

  async disableTotp(userId: string, client?: PoolClient): Promise<void> {
    const run = async (c: PoolClient): Promise<void> => {
      await c.query(
        `UPDATE user_mfa_settings
         SET totp_enabled = FALSE, totp_secret_encrypted = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $1;`,
        [userId],
      );
      await c.query(`DELETE FROM user_backup_codes WHERE user_id = $1;`, [userId]);
    };
    return client ? run(client) : withTransaction(run);
  }

  async replaceBackupCodes(
    userId: string,
    codeHashes: readonly string[],
    client?: PoolClient,
  ): Promise<void> {
    const run = async (c: PoolClient): Promise<void> => {
      await c.query(`DELETE FROM user_backup_codes WHERE user_id = $1;`, [userId]);
      for (const hash of codeHashes) {
        await c.query(
          `INSERT INTO user_backup_codes (id, user_id, code_hash)
           VALUES ($1, $2, $3);`,
          [uuidv7(), userId, hash],
        );
      }
    };
    return client ? run(client) : withTransaction(run);
  }

  async consumeBackupCode(userId: string, codeHash: string, client?: PoolClient): Promise<boolean> {
    const db = client ?? pool;
    const result = await db.query(
      `UPDATE user_backup_codes
       SET used_at = CURRENT_TIMESTAMP
       WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL
       RETURNING id;`,
      [userId, codeHash],
    );
    return (result.rowCount ?? 0) > 0;
  }
}

export const mfaRepository = new MfaRepository();
