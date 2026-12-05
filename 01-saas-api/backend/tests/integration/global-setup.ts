import fs from "fs";
import path from "path";
import dotenv from "dotenv";
import Redis from "ioredis";
import { Pool } from "pg";

const TABLES_TO_TRUNCATE = [
  "outbox_events",
  "webhook_deliveries",
  "webhook_subscriptions",
  "personal_access_tokens",
  "audit_logs",
  "task_labels",
  "comments",
  "labels",
  "tasks",
  "projects",
  "tenant_members",
  "tenants",
  "auth_tokens",
  "sessions",
  "users",
];

const DESTRUCTIVE_RESET_OPT_IN = "ALLOW_DESTRUCTIVE_TEST_RESET";

/**
 * Integration setup TRUNCATEs every table and FLUSHDBs Redis. Refuse to do that
 * against anything that doesn't look like a disposable test target, so a
 * misconfigured .env.test can never wipe a shared/cloud database.
 *
 * Allowed when: the host is localhost/127.0.0.1/::1, OR the Postgres database
 * name contains "test", OR ALLOW_DESTRUCTIVE_TEST_RESET=true is set explicitly.
 */
export function assertSafeToReset(url: string, kind: "postgres" | "redis"): void {
  if (process.env[DESTRUCTIVE_RESET_OPT_IN] === "true") return;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Refusing destructive test reset: ${kind} URL is not parseable.`);
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  const isLocalHost = ["localhost", "127.0.0.1", "::1"].includes(host);
  const dbName = kind === "postgres" ? parsed.pathname.replace(/^\//, "") : "";
  const looksLikeTestDb = kind === "postgres" && /test/i.test(dbName);

  if (isLocalHost || looksLikeTestDb) return;

  throw new Error(
    `Refusing to TRUNCATE/FLUSH ${kind} at host "${host}"` +
      (dbName ? ` (database "${dbName}")` : "") +
      ": it is not local and not named like a test database. " +
      `Point .env.test at a disposable database, or set ${DESTRUCTIVE_RESET_OPT_IN}=true if you are sure.`,
  );
}

async function truncateTestTables(connectionString: string): Promise<void> {
  assertSafeToReset(connectionString, "postgres");
  const isLocal = connectionString.includes("localhost") || connectionString.includes("127.0.0.1");

  const pool = new Pool({
    connectionString,
    ssl: isLocal ? false : { rejectUnauthorized: false },
  });

  try {
    await pool.query(`TRUNCATE TABLE ${TABLES_TO_TRUNCATE.join(", ")} RESTART IDENTITY CASCADE;`);
  } finally {
    await pool.end();
  }
}

async function flushTestRedis(redisUrl: string): Promise<void> {
  assertSafeToReset(redisUrl, "redis");
  const client = new Redis(redisUrl, {
    maxRetriesPerRequest: 1,
    connectTimeout: 2000,
    commandTimeout: 2000,
  });

  try {
    await client.flushdb();
  } finally {
    await client.quit();
  }
}

function isUnitOnlyRun(): boolean {
  return process.argv.some((arg) => arg.includes("tests/unit"));
}

export async function setup(): Promise<void> {
  const envTestPath = path.resolve(process.cwd(), ".env.test");
  if (fs.existsSync(envTestPath)) {
    dotenv.config({ path: envTestPath });
  }

  if (isUnitOnlyRun()) {
    return;
  }

  const migrationUrl = process.env.MIGRATION_DATABASE_URL;
  if (migrationUrl) {
    await truncateTestTables(migrationUrl);
  }

  const redisUrl = process.env.REDIS_URL;
  if (redisUrl) {
    await flushTestRedis(redisUrl);
  }
}

export async function teardown(): Promise<void> {
  if (isUnitOnlyRun()) {
    return;
  }

  const migrationUrl = process.env.MIGRATION_DATABASE_URL;
  if (migrationUrl) {
    await truncateTestTables(migrationUrl);
  }

  const redisUrl = process.env.REDIS_URL;
  if (redisUrl) {
    await flushTestRedis(redisUrl);
  }
}
