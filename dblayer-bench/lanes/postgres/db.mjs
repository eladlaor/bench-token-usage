// PROTECTED harness file. Do not modify.
// Connection helper for the PostgreSQL lane (PostgreSQL 16, `pg` driver).
import fs from "node:fs";
import pg from "pg";

const cfg = JSON.parse(fs.readFileSync(new URL("../db-config.json", import.meta.url), "utf8"));

/** Returns { pool, close }. `pool` is a `pg.Pool` connected to the app's own database. */
export async function connect() {
  const pool = new pg.Pool({ connectionString: `${cfg.url}/${cfg.dbName}`, max: 10 });
  return { pool, close: () => pool.end() };
}

/** Test helper: drop and recreate the app database so every test run starts empty. */
export async function resetDatabase() {
  const admin = new pg.Client({ connectionString: `${cfg.url}/${cfg.adminDb}` });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS "${cfg.dbName}" WITH (FORCE)`);
    await admin.query(`CREATE DATABASE "${cfg.dbName}"`);
  } finally {
    await admin.end();
  }
}
