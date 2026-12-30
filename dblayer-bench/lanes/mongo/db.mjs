// PROTECTED harness file. Do not modify.
// Connection helper for the MongoDB lane (MongoDB 8.3, replica set, official `mongodb` driver).
import fs from "node:fs";
import { MongoClient } from "mongodb";

const cfg = JSON.parse(fs.readFileSync(new URL("../db-config.json", import.meta.url), "utf8"));

/** Returns { client, db, close }. `db` is the app's database (a MongoDB `Db`). Transactions are supported. */
export async function connect() {
  const client = new MongoClient(cfg.url);
  await client.connect();
  return { client, db: client.db(cfg.dbName), close: () => client.close() };
}

/** Test helper: drop the app database so every test run starts empty. */
export async function resetDatabase() {
  const client = new MongoClient(cfg.url);
  await client.connect();
  try {
    await client.db(cfg.dbName).dropDatabase();
  } finally {
    await client.close();
  }
}
