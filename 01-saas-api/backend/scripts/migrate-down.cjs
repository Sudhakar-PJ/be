#!/usr/bin/env node
/**
 * Roll back the most recent migration(s).
 *
 * Why this exists: migrations here are split into NNN_name.up.sql / NNN_name.down.sql,
 * which node-pg-migrate has no native notion of. `migrate:up` records each run as
 * "NNN_name.up" in pgmigrations, so `node-pg-migrate down` (with .up files ignored)
 * can never match a recorded name and refuses to run. This script does the rollback
 * explicitly: for the latest recorded "NNN_name.up", run NNN_name.down.sql and delete
 * its pgmigrations row in the same transaction.
 *
 * Usage:  node scripts/migrate-down.cjs [count]     (default count: 1)
 * Reads MIGRATION_DATABASE_URL (schema owner), like migrate:up.
 *
 * Takes node-pg-migrate's advisory lock, so it cannot interleave with a concurrent
 * `migrate:up`. Plain JS + `pg` only, so it also runs in the production image.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { Client } = require("pg");

// Same key node-pg-migrate uses for pg_advisory_lock.
const NODE_PG_MIGRATE_LOCK_ID = "7241865325823964";
const MIGRATIONS_DIR = path.resolve(__dirname, "..", "migrations");
const MIGRATIONS_TABLE = "pgmigrations";

function parseCount(arg) {
  if (arg === undefined) return 1;
  const n = Number(arg);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`count must be a positive integer, got "${arg}"`);
  }
  return n;
}

async function rollbackOne(client) {
  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock($1)", [NODE_PG_MIGRATE_LOCK_ID]);

    const { rows } = await client.query(
      `SELECT id, name FROM ${MIGRATIONS_TABLE} ORDER BY run_on DESC, id DESC LIMIT 1 FOR UPDATE`,
    );
    if (rows.length === 0) {
      await client.query("ROLLBACK");
      return null;
    }

    const { id, name } = rows[0];
    if (!name.endsWith(".up")) {
      throw new Error(`Latest recorded migration "${name}" does not end in ".up"; refusing to guess its down file.`);
    }
    const base = name.slice(0, -".up".length);
    const downFile = path.join(MIGRATIONS_DIR, `${base}.down.sql`);
    if (!fs.existsSync(downFile)) {
      throw new Error(`No down migration for "${name}": expected ${downFile}`);
    }

    await client.query(fs.readFileSync(downFile, "utf8"));
    await client.query(`DELETE FROM ${MIGRATIONS_TABLE} WHERE id = $1`, [id]);
    await client.query("COMMIT");
    return base;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  }
}

async function main() {
  const count = parseCount(process.argv[2]);
  const connectionString = process.env.MIGRATION_DATABASE_URL;
  if (!connectionString) {
    throw new Error("MIGRATION_DATABASE_URL is not set.");
  }

  const client = new Client({ connectionString });
  await client.connect();
  try {
    for (let i = 0; i < count; i++) {
      const rolledBack = await rollbackOne(client);
      if (rolledBack === null) {
        console.log("No migrations left to roll back.");
        break;
      }
      console.log(`### ROLLED BACK ${rolledBack} ###`);
    }
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(`Rollback failed: ${err.message}`);
  process.exit(1);
});
