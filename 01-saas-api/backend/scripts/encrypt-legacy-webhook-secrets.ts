/* eslint-disable no-console */
/**
 * One-off backfill: envelope-encrypt webhook secrets still stored in plaintext
 * (rows created before encryption was introduced). Idempotent; safe to re-run.
 *
 *   npx tsx scripts/encrypt-legacy-webhook-secrets.ts
 *
 * Deliveries also upgrade legacy rows lazily, but inactive subscriptions are never
 * delivered to, so their plaintext secrets would otherwise stay in the table forever.
 */
import { pool, setSystemTenantContext } from "../src/config/database";
import { encryptSecret } from "../src/lib/envelope-encryption";

async function main(): Promise<void> {
  const client = await pool.connect();
  let upgraded = 0;
  try {
    const tenants = await client.query<{ id: string }>(`SELECT id FROM tenants`);
    for (const { id: tenantId } of tenants.rows) {
      await client.query("BEGIN");
      try {
        // webhook_subscriptions is under FORCE RLS: scope the transaction to the tenant.
        await setSystemTenantContext(client, tenantId);
        const rows = await client.query<{ id: string; secret: string }>(
          `SELECT id, secret FROM webhook_subscriptions
           WHERE tenant_id = $1 AND secret NOT LIKE 'v1:%' FOR UPDATE`,
          [tenantId],
        );
        for (const row of rows.rows) {
          await client.query(
            `UPDATE webhook_subscriptions SET secret = $3, updated_at = CURRENT_TIMESTAMP
             WHERE tenant_id = $1 AND id = $2`,
            [tenantId, row.id, encryptSecret(row.secret, `${tenantId}:${row.id}`)],
          );
          upgraded++;
        }
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }
    console.log(`Encrypted ${upgraded} legacy webhook secret(s).`);
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
