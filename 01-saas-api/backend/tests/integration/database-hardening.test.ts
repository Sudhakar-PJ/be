import { type PoolClient } from "pg";
import { afterAll, describe, expect, it, vi } from "vitest";
import { pool, query, withTenantTransaction, withTransaction } from "../../src/config/database";
import { logger } from "../../src/config/logger";
import { redis } from "../../src/config/redis";
import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { errorHandler } from "../../src/middleware/errorHandler";

afterAll(async () => {
  await pool.end();
  await redis.quit();
});

describe("Phase 0.14: Database Driver Hardening", () => {
  it("should configure statement_timeout, idle_in_transaction_session_timeout, and query_timeout", async () => {
    expect(pool.options.query_timeout).toBe(15000);

    const timeouts = await withTransaction(async (client) => {
      const stmtRes = await client.query<{ statement_timeout: string }>(`SHOW statement_timeout;`);
      const idleRes = await client.query<{ idle_in_transaction_session_timeout: string }>(
        `SHOW idle_in_transaction_session_timeout;`,
      );
      return {
        statementTimeout: stmtRes.rows[0]?.statement_timeout,
        idleTimeout: idleRes.rows[0]?.idle_in_transaction_session_timeout,
      };
    });

    expect(timeouts.statementTimeout).toBe("10s");
    expect(timeouts.idleTimeout).toBe("15s");
  });

  it("should redact raw query parameters from error logs on failed queries", async () => {
    const errorSpy = vi.spyOn(logger, "error");
    const sensitiveSecret = "whsec_super_secret_should_never_be_logged";

    try {
      await expect(query("SELECT $1::uuid AS bad_cast", [sensitiveSecret])).rejects.toThrow();

      expect(errorSpy).toHaveBeenCalledTimes(1);
      const loggedMeta = JSON.stringify(errorSpy.mock.calls[0]?.[0] ?? {});
      expect(loggedMeta).not.toContain(sensitiveSecret);
      expect(loggedMeta).toContain('"paramCount":1');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("should preserve the original error and release(err) when ROLLBACK throws", async () => {
    const originalError = new Error("Primary domain SQL failure");
    const rollbackError = new Error("Socket dropped during ROLLBACK");

    const fakeRelease = vi.fn();
    const fakeQuery = vi.fn(async (sql: string) => {
      if (sql === "ROLLBACK") {
        throw rollbackError;
      }
      return { rows: [], rowCount: 0 };
    });

    const fakeClient = {
      query: fakeQuery,
      release: fakeRelease,
    } as unknown as PoolClient;

    const connectSpy = vi.spyOn(pool, "connect").mockResolvedValueOnce(fakeClient as never);

    try {
      await expect(
        withTransaction(async () => {
          throw originalError;
        }),
      ).rejects.toThrow("Primary domain SQL failure");

      expect(fakeRelease).toHaveBeenCalledTimes(1);
      expect(fakeRelease).toHaveBeenCalledWith(rollbackError);
    } finally {
      connectSpy.mockRestore();
    }
  });

  it("should also preserve original error and discard client in withTenantTransaction on ROLLBACK failure", async () => {
    const originalError = new Error("Tenant write violation");
    const rollbackError = new Error("Connection reset on ROLLBACK");

    const fakeRelease = vi.fn();
    const fakeQuery = vi.fn(async (sql: string) => {
      if (sql === "ROLLBACK") {
        throw rollbackError;
      }
      return { rows: [], rowCount: 0 };
    });

    const fakeClient = {
      query: fakeQuery,
      release: fakeRelease,
    } as unknown as PoolClient;

    const connectSpy = vi.spyOn(pool, "connect").mockResolvedValueOnce(fakeClient as never);

    try {
      await expect(
        withTenantTransaction("00000000-0000-0000-0000-000000000001", async () => {
          throw originalError;
        }),
      ).rejects.toThrow("Tenant write violation");

      expect(fakeRelease).toHaveBeenCalledTimes(1);
      expect(fakeRelease).toHaveBeenCalledWith(rollbackError);
    } finally {
      connectSpy.mockRestore();
    }
  });
});
describe("Phase 0.15: Tenant-Safe Composite FKs & FK Indexes", () => {
  it("should reject cross-tenant parent references on tasks and comments with Postgres 23503", async () => {
    const userId = randomUUID();
    const tenantAId = randomUUID();
    const tenantBId = randomUUID();
    const projectBId = randomUUID();
    const taskBId = randomUUID();
    const suffix = userId.slice(0, 8);

    await withTransaction(async (client) => {
      await client.query(
        `INSERT INTO users (id, email, password_hash, full_name) VALUES ($1, $2, $3, $4)`,
        [userId, `fk-test-${suffix}@example.com`, "hashed", "FK Test User"],
      );
      await client.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, $2, $3), ($4, $5, $6)`, [
        tenantAId,
        "Tenant A",
        `tenant-a-${suffix}`,
        tenantBId,
        "Tenant B",
        `tenant-b-${suffix}`,
      ]);
    });

    try {
      await withTenantTransaction(tenantBId, async (client) => {
        await client.query(
          `INSERT INTO projects (id, tenant_id, name, key, created_by) VALUES ($1, $2, $3, $4, $5)`,
          [projectBId, tenantBId, "Tenant B Project", "TENB", userId],
        );
        await client.query(
          `INSERT INTO tasks (id, tenant_id, project_id, number, title, created_by) VALUES ($1, $2, $3, 1, $4, $5)`,
          [taskBId, tenantBId, projectBId, "Tenant B Task", userId],
        );
      });

      // Tenant A attempts to attach a task to Tenant B's projectId
      await expect(
        withTenantTransaction(tenantAId, async (client) => {
          await client.query(
            `INSERT INTO tasks (id, tenant_id, project_id, number, title, created_by) VALUES ($1, $2, $3, 1, $4, $5)`,
            [randomUUID(), tenantAId, projectBId, "Cross-tenant task", userId],
          );
        }),
      ).rejects.toMatchObject({
        code: "23503",
        constraint: "fk_tasks_tenant_project",
      });

      // Tenant A attempts to attach a comment to Tenant B's taskId
      await expect(
        withTenantTransaction(tenantAId, async (client) => {
          await client.query(
            `INSERT INTO comments (id, tenant_id, task_id, author_id, content) VALUES ($1, $2, $3, $4, $5)`,
            [randomUUID(), tenantAId, taskBId, userId, "Cross-tenant comment"],
          );
        }),
      ).rejects.toMatchObject({
        code: "23503",
        constraint: "fk_comments_tenant_task",
      });
    } finally {
      await withTenantTransaction(tenantBId, async (client) => {
        await client.query(`DELETE FROM tasks WHERE id = $1`, [taskBId]);
        await client.query(`DELETE FROM projects WHERE id = $1`, [projectBId]);
      });
      await withTransaction(async (client) => {
        await client.query(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, [
          [tenantAId, tenantBId],
        ]);
        await client.query(`DELETE FROM users WHERE id = $1`, [userId]);
      });
    }
  });

  it("should have all 8 unindexed user-referencing FK indexes created in pg_indexes", async () => {
    const expectedIndexes = [
      "idx_tasks_assignee_id",
      "idx_tasks_created_by",
      "idx_projects_created_by",
      "idx_comments_author_id",
      "idx_audit_logs_actor_id",
      "idx_webhook_subscriptions_created_by",
      "idx_pats_user_id",
      "idx_auth_tokens_user_id",
    ];

    const res = await query<{ indexname: string }>(
      `SELECT indexname
       FROM pg_indexes
       WHERE schemaname = 'public'
         AND indexname = ANY($1::text[])`,
      [expectedIndexes],
    );

    const found = res.rows.map((r) => r.indexname).sort();
    expect(found).toEqual([...expectedIndexes].sort());
  });
});
describe("Phase 0.17: Postgres Error Mapping", () => {
  function createErrorTestApp() {
    const testApp = express();

    testApp.get("/pg-22p02", async (_req, _res, next) => {
      try {
        await query("SELECT $1::uuid", ["not-a-valid-uuid"]);
      } catch (err) {
        next(err);
      }
    });

    testApp.get("/pg-23503", async (_req, _res, next) => {
      try {
        await query(
          `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'MEMBER')`,
          [randomUUID(), randomUUID()],
        );
      } catch (err) {
        next(err);
      }
    });

    testApp.get("/pg-23514", async (_req, _res, next) => {
      try {
        await query(
          `INSERT INTO tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'SUPERADMIN')`,
          [randomUUID(), randomUUID()],
        );
      } catch (err) {
        next(err);
      }
    });

    testApp.get("/pg-code/:code", (req, _res, next) => {
      const err = new Error("Simulated DB error") as Error & { code?: string };
      err.code = req.params.code as string;
      next(err);
    });

    testApp.use(errorHandler);
    return testApp;
  }

  it("should map real PostgreSQL 22P02, 23503, and 23514 errors to safe RFC 9457 responses without leaking internal details", async () => {
    const testApp = createErrorTestApp();

    const badSyntaxRes = await request(testApp).get("/pg-22p02");
    expect(badSyntaxRes.status).toBe(400);
    expect(badSyntaxRes.body.code).toBe("INVALID_INPUT_SYNTAX");
    expect(JSON.stringify(badSyntaxRes.body)).not.toContain("not-a-valid-uuid");

    const fkRes = await request(testApp).get("/pg-23503");
    expect(fkRes.status).toBe(400);
    expect(fkRes.body.code).toBe("INVALID_REFERENCE");
    expect(JSON.stringify(fkRes.body)).not.toContain("tenant_members");
    expect(JSON.stringify(fkRes.body)).not.toContain("Key (");

    const checkRes = await request(testApp).get("/pg-23514");
    expect(checkRes.status).toBe(422);
    expect(checkRes.body.code).toBe("CONSTRAINT_VIOLATION");
  });

  it("should map 40001 and 40P01 to 409 Conflict with Retry-After and ignore Object.prototype keys", async () => {
    const testApp = createErrorTestApp();

    const serializationRes = await request(testApp).get("/pg-code/40001");
    expect(serializationRes.status).toBe(409);
    expect(serializationRes.body.code).toBe("TRANSACTION_CONFLICT");
    expect(serializationRes.headers["retry-after"]).toBe("1");

    const deadlockRes = await request(testApp).get("/pg-code/40P01");
    expect(deadlockRes.status).toBe(409);
    expect(deadlockRes.body.code).toBe("DEADLOCK_DETECTED");
    expect(deadlockRes.headers["retry-after"]).toBe("1");

    const protoKeyRes = await request(testApp).get("/pg-code/toString");
    expect(protoKeyRes.status).toBe(500);
    expect(protoKeyRes.body.code).toBe("INTERNAL_SERVER_ERROR");
  });
});
