import { type PoolClient } from "pg";
import { pool } from "../../config/database";

export interface UserIdentityRecord {
  id: string;
  user_id: string;
  provider: string;
  provider_subject: string;
  email: string;
  created_at: Date;
}

export class OidcRepository {
  async findByProviderSubject(
    provider: string,
    providerSubject: string,
    client?: PoolClient,
  ): Promise<UserIdentityRecord | null> {
    const db = client ?? pool;
    const result = await db.query<UserIdentityRecord>(
      `SELECT id, user_id, provider, provider_subject, email, created_at
       FROM user_identities
       WHERE provider = $1 AND provider_subject = $2
       LIMIT 1;`,
      [provider, providerSubject],
    );
    return result.rows[0] ?? null;
  }

  async linkIdentity(
    input: {
      id: string;
      userId: string;
      provider: string;
      providerSubject: string;
      email: string;
    },
    client?: PoolClient,
  ): Promise<UserIdentityRecord> {
    const db = client ?? pool;
    const result = await db.query<UserIdentityRecord>(
      `INSERT INTO user_identities (id, user_id, provider, provider_subject, email)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, user_id, provider, provider_subject, email, created_at;`,
      [input.id, input.userId, input.provider, input.providerSubject, input.email.toLowerCase()],
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error("Failed to link OIDC user identity");
    }
    return row;
  }
}

export const oidcRepository = new OidcRepository();
