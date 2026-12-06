import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { uuidv7 } from "uuidv7";
import { pool, withTenantTransaction } from "../../src/config/database";
import { redis } from "../../src/config/redis";

describe("Phase 0.1: Database-Level RLS Enforcement (app_runtime)", () => {
  const tenantId = uuidv7();
  const userId = uuidv7();
  const projectId = uuidv7();

  beforeAll(async () => {
    const suffix = Date.now();
    await pool.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, $2, $3)`, [
      tenantId,
      `RLS Corp ${suffix}`,
      `rls-corp-${suffix}`,
    ]);
    await pool.query(
      `INSERT INTO users (id, email, password_hash, full_name) VALUES ($1, $2, $3, $4)`,
      [userId, `rls_${suffix}@example.com`, "not-a-real-hash", "RLS Tester"],
    );

    await withTenantTransaction(tenantId, (client) =>
      client.query(
        `INSERT INTO projects (id, tenant_id, name, key, created_by) VALUES ($1, $2, 'Isolated Project', 'RLS', $3)`,
        [projectId, tenantId, userId],
      ),
    );
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
    await pool.query(`DELETE FROM users WHERE id = $1`, [userId]);
    await pool.end();
    await redis.quit();
  });

  it("should connect as a non-superuser role with NOBYPASSRLS", async () => {
    const res = await pool.query<{
      current_user: string;
      rolbypassrls: boolean;
      rolsuper: boolean;
    }>(
      `SELECT current_user, rolbypassrls, rolsuper
       FROM pg_roles
       WHERE rolname = current_user`,
    );

    const role = res.rows[0];
    expect(role).toBeDefined();
    expect(role?.current_user).toBe("app_runtime");
    expect(role?.rolbypassrls).toBe(false);
    expect(role?.rolsuper).toBe(false);
  });

  it("should return 0 rows when querying RLS-protected tables without app.current_tenant", async () => {
    const res = await pool.query(`SELECT id FROM projects WHERE id = $1`, [projectId]);
    expect(res.rowCount).toBe(0);
  });

  it("should reject INSERTs into RLS-protected tables without app.current_tenant (42501)", async () => {
    await expect(
      pool.query(
        `INSERT INTO projects (id, tenant_id, name, key, created_by) VALUES ($1, $2, 'Bypass', 'BYP', $3)`,
        [uuidv7(), tenantId, userId],
      ),
    ).rejects.toMatchObject({
      code: "42501",
    });
  });
});
