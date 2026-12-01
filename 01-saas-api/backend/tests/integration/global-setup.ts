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

async function truncateTestTables(connectionString: string): Promise<void> {
  const isLocal =
    connectionString.includes("localhost") || connectionString.includes("127.0.0.1");

  const pool = new Pool({
    connectionString,
    ssl: isLocal ? false : { rejectUnauthorized: false },
  });

  try {
    await pool.query(
      `TRUNCATE TABLE ${TABLES_TO_TRUNCATE.join(", ")} RESTART IDENTITY CASCADE;`,
    );
  } finally {
    await pool.end();
  }
}

async function flushTestRedis(redisUrl: string): Promise<void> {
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