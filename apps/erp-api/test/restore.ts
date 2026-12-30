import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createDb, type Database } from "@ticketya/erp-db";
import { Client, Pool } from "pg";
import { afterEach } from "vitest";

export const closing: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
});
/** Its database is dropped while the last connections close, which is not a failure. */
export function poolOf(url: string): Pool {
  const pool = new Pool({ connectionString: url });
  pool.on("error", () => {});
  pool.on("connect", (client) => client.on("error", () => {}));
  return pool;
}
export function open(url: string): Database {
  const pool = poolOf(url);
  closing.push(() => pool.end());
  return createDb(pool);
}

/** The same rows in another database, as a backup loaded later. */
export async function copyOf(url: string): Promise<string> {
  const server = new URL(url);
  const source = server.pathname.slice(1);
  server.pathname = "/postgres";
  const copy = new URL(url);
  copy.pathname = `/erp_test_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const run = async (text: string) => {
    const client = new Client({ connectionString: server.href });
    await client.connect();
    await client.query(text).finally(() => client.end());
  };
  await run(`create database ${copy.pathname.slice(1)} template ${source}`);
  closing.push(() => run(`drop database ${copy.pathname.slice(1)} with (force)`));
  return copy.href;
}

export const command = (url: string, ...args: string[]) => commandWith({}, url, ...args);

/** With more variables of the environment. */
export const commandWith = (variables: Record<string, string>, url: string, ...args: string[]) =>
  new Promise<{ code: number; output: string }>((resolve) => {
    const cwd = fileURLToPath(new URL("..", import.meta.url));
    const options = { cwd, env: { ...process.env, ERP_RESTORE_DATABASE_URL: url, ...variables } };
    execFile("node_modules/.bin/tsx", ["scripts/after-restore/index.ts", ...args], options, (error, stdout, stderr) =>
      resolve({ code: Number(error?.code ?? 0), output: stdout + stderr }),
    );
  });
