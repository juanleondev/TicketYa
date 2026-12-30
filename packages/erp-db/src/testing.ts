import { randomBytes } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { Client } from "pg";
import { isLocalUrl } from "./environments";
import { applyMigrations } from "./migrate";

/** Server where test databases are created. Its user must be allowed to create databases. */
const SERVER_URL = process.env.ERP_TEST_DATABASE_URL || "postgres://erp:erp@127.0.0.1:5432/postgres";

async function onServer(run: (client: Client) => Promise<unknown>) {
  if (!isLocalUrl(SERVER_URL)) throw new Error("ERP_TEST_DATABASE_URL must point to this machine.");
  const client = new Client({ connectionString: SERVER_URL });
  try {
    await client.connect();
  } catch (cause) {
    throw new Error("No Postgres for the ERP tests. Start it: pnpm --filter @ticketya/erp-db db:up", { cause });
  }
  try {
    await run(client);
  } finally {
    await client.end();
  }
}

/** `pool.end()` returns before its sockets close: wait for them, and cut only what stays open. */
async function dropDatabase(client: Client, name: string) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const { rowCount } = await client.query("select 1 from pg_stat_activity where datname = $1", [name]);
    if (!rowCount) break;
    await setTimeout(100);
  }
  await client.query(`drop database if exists ${name} with (force)`);
}

export interface TestDatabase {
  url: string;
  drop: () => Promise<void>;
}

/**
 * A new database for one test run, migrated unless told otherwise. Rows cannot be deleted, so
 * tests never clean up: they use their own tenant and the whole database is dropped at the end.
 */
export async function createTestDatabase(options: { migrate?: boolean } = {}): Promise<TestDatabase> {
  const name = `erp_test_${randomBytes(6).toString("hex")}`;
  const url = new URL(SERVER_URL);
  url.pathname = `/${name}`;
  const drop = () => onServer((client) => dropDatabase(client, name));
  await onServer((client) => client.query(`create database ${name}`));
  try {
    if (options.migrate !== false) await applyMigrations(url.href);
  } catch (error) {
    await drop();
    throw error;
  }
  return { url: url.href, drop };
}
