import { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";
import { env } from "./env";
import { logger } from "./logger";
import { resolveDatabaseSsl } from "./database-ssl";
import { dbErrorsTotal, dbQueryDurationSeconds } from "../metrics/database.metrics";
import { getRequestContext } from "../lib/context";

const ssl = resolveDatabaseSsl(env.DATABASE_SSL_MODE, env.NODE_ENV, env.DATABASE_URL);

export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  min: env.DATABASE_POOL_MIN,
  max: env.DATABASE_POOL_MAX,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: env.DATABASE_CONNECTION_TIMEOUT_MS,
  statement_timeout: 10000,
  idle_in_transaction_session_timeout: 15000,
  query_timeout: 15000,
  ...(ssl && { ssl }),
});

if (env.NODE_ENV === "production" && env.DATABASE_SSL_MODE !== "auto") {
  logger.warn(
    { databaseSslMode: env.DATABASE_SSL_MODE },
    env.DATABASE_SSL_MODE === "verify-full"
      ? "PostgreSQL TLS: verified"
      : "PostgreSQL TLS is not fully verified; only safe on a trusted private network",
  );
}

pool.on("error", (err: Error) => {
  logger.error({ err }, "Unexpected error on idle PostgreSQL client");
});
pool.on("connect", () => {
  logger.debug("New PostgreSQL client connection established in pool");
});

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<QueryResult<T>> {
  const queryStartTime = process.hrtime.bigint();
  const operation = text.trim().split(/\s+/)[0]?.toUpperCase() || "UNKNOWN";
  const paramCount = params?.length ?? 0;

  try {
    const result = await pool.query<T>(text, params);
    const durationNs = process.hrtime.bigint() - queryStartTime;
    const durationSeconds = Number(durationNs) / 1e9;

    dbQueryDurationSeconds.observe({ operation }, durationSeconds);

    logger.debug(
      {
        query: text,
        paramCount,
        durationMs: Math.round(durationSeconds * 1000),
        rowCount: result.rowCount,
      },
      "SQL query executed",
    );
    return result;
  } catch (error) {
    const durationNs = process.hrtime.bigint() - queryStartTime;
    const durationSeconds = Number(durationNs) / 1e9;
    const errorCode = (error as { code?: string })?.code || "UNKNOWN";

    dbErrorsTotal.inc({ error_type: errorCode });

    logger.error(
      {
        query: text,
        paramCount,
        durationMs: Math.round(durationSeconds * 1000),
        errorCode,
      },
      "SQL query failed",
    );
    throw error;
  }
}

async function executeInTransaction<T>(
  callback: (client: PoolClient) => Promise<T>,
  tenantId?: string,
): Promise<T> {
  const client = await pool.connect();
  let releaseError: Error | boolean | undefined;

  try {
    await client.query("BEGIN");
    // Enforce transaction-local timeouts (works even behind PgBouncer/Neon pooler)
    if (tenantId !== undefined) {
      const store = getRequestContext();
      await client.query(
        `SELECT
          set_config('statement_timeout', '10000', true),
          set_config('idle_in_transaction_session_timeout', '15000', true),
          set_config('app.current_tenant', $1, true),
          set_config('app.current_user', $2, true),
          set_config('app.current_tenant_role', $3, true)`,
        [tenantId, store?.userId ?? "", store?.tenantRole ?? ""],
      );
    } else {
      await client.query(
        `SELECT
          set_config('statement_timeout', '10000', true),
          set_config('idle_in_transaction_session_timeout', '15000', true)`,
      );
    }
    const result = await callback(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      releaseError = rollbackError instanceof Error ? rollbackError : true;
      logger.error(
        {
          err: rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
          tenantId,
        },
        "PostgreSQL ROLLBACK failed; discarding broken client from pool",
      );
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
}

/**
 * Switches the RLS tenant context *inside an already-open transaction* to a
 * system context for `tenantId` (no acting user / role, so user-level policies
 * such as private-project visibility do not filter rows).
 *
 * Use only for trusted cross-tenant maintenance (account anonymization, credential
 * revocation) that must stay atomic across several tenants. `set_config(..., true)`
 * is transaction-local, so the context disappears at COMMIT/ROLLBACK.
 */
export async function setSystemTenantContext(client: PoolClient, tenantId: string): Promise<void> {
  await client.query(
    `SELECT
      set_config('app.current_tenant', $1, true),
      set_config('app.current_user', '', true),
      set_config('app.current_tenant_role', '', true)`,
    [tenantId],
  );
}

export async function withTransaction<T>(callback: (client: PoolClient) => Promise<T>): Promise<T> {
  return executeInTransaction(callback);
}

export async function withTenantTransaction<T>(
  tenantId: string,
  callback: (client: PoolClient) => Promise<T>,
): Promise<T> {
  return executeInTransaction(callback, tenantId);
}

export async function checkDatabaseHealth(): Promise<boolean> {
  try {
    const result = await pool.query("SELECT 1 AS healthy");
    return result.rowCount === 1;
  } catch (err) {
    logger.error({ err }, "Database health check failed");
    return false;
  }
}

export async function closeDatabasePool(): Promise<void> {
  logger.info("Closing PostgreSQL connection pool...");
  await pool.end();
  logger.info("PostgreSQL connection pool drained successfully");
}
