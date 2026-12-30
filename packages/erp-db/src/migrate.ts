import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";

export const MIGRATIONS_DIR = fileURLToPath(new URL("../migrations", import.meta.url));

/** Any fixed number: on the same database, one migration run at a time and none during a backup. */
export const MIGRATION_LOCK = 7_310_116;

interface JournalEntry {
  tag: string;
  when: number;
}

export function readJournal(dir = MIGRATIONS_DIR): JournalEntry[] {
  return JSON.parse(readFileSync(path.join(dir, "meta/_journal.json"), "utf8")).entries;
}

/**
 * Drizzle only runs migrations newer than the last one applied, so a migration merged with an
 * older date would be skipped without a word. This finds those, files edited after they ran, and
 * applied migrations missing from the journal: a regenerated copy would run their data changes twice.
 */
export function findProblems(journal: JournalEntry[], applied: Map<number, string>, dir = MIGRATIONS_DIR): string[] {
  const problems: string[] = [];
  const last = Math.max(0, ...applied.keys());
  journal.forEach((entry, index) => {
    const previous = journal[index - 1];
    if (previous && entry.when <= previous.when) {
      problems.push(`${entry.tag} is not newer than ${previous.tag}: regenerate it`);
    }
    const hash = applied.get(entry.when);
    if (hash === undefined) {
      if (entry.when <= last) problems.push(`${entry.tag} is older than the last applied migration: regenerate it`);
      return;
    }
    const content = readFileSync(path.join(dir, `${entry.tag}.sql`));
    if (createHash("sha256").update(content).digest("hex") !== hash) {
      problems.push(`${entry.tag} changed after it was applied: restore it and add a new migration`);
    }
  });
  // Newer ones are fine: an older release is being deployed again.
  const known = new Set(journal.map((entry) => entry.when));
  const newest = Math.max(0, ...known);
  for (const when of applied.keys()) {
    if (when < newest && !known.has(when)) {
      problems.push(`the migration applied with date ${when} is missing from the journal: restore it`);
    }
  }
  return problems;
}

async function appliedMigrations(client: Client): Promise<Map<number, string>> {
  const { rows: found } = await client.query(`select to_regclass('drizzle.__drizzle_migrations') as name`);
  if (!found[0].name) return new Map();
  const { rows } = await client.query("select created_at, hash from drizzle.__drizzle_migrations");
  return new Map(rows.map((row) => [Number(row.created_at), row.hash]));
}

/**
 * Applies the pending migrations in one transaction and returns their names. Needs a direct
 * connection: the lock belongs to the session, which a transaction pooler does not keep.
 */
export async function applyMigrations(
  connectionString: string,
  dir = MIGRATIONS_DIR,
  lockTimeout = "15min",
): Promise<string[]> {
  const client = new Client({ connectionString, keepAlive: true, keepAliveInitialDelayMillis: 60_000 });
  await client.connect();
  try {
    await client.query("select set_config('lock_timeout', $1, false)", [lockTimeout]);
    await client.query("select pg_advisory_lock($1)", [MIGRATION_LOCK]).catch((error) => {
      if (error.code !== "55P03") throw error;
      throw new Error("Migrations not applied: a backup or another migration is still running. Try again later.");
    });
    await client.query("reset lock_timeout");
    const journal = readJournal(dir);
    const before = await appliedMigrations(client);
    const problems = findProblems(journal, before, dir);
    if (problems.length > 0) throw new Error(`Migrations not applied:\n- ${problems.join("\n- ")}`);
    await migrate(drizzle(client), { migrationsFolder: dir });
    return journal.filter((entry) => !before.has(entry.when)).map((entry) => entry.tag);
  } finally {
    await client.end();
  }
}
