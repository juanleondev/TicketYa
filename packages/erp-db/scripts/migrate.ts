import { Client } from "pg";
import { databaseUrl, type Environment } from "../src/environments";
import { applyMigrations, MigrationMismatchError } from "../src/migrate";

// `--exact` also rejects applied migrations that are no longer in the files. Previews use it to know
// when to start again. Exit code 3: the database does not match the files. Any other error: 1.
const exact = process.argv.includes("--exact");
const environment = process.argv[2] as Environment;
if (!["local", "staging", "production", "preview"].includes(environment)) {
  console.error("Usage: tsx scripts/migrate.ts <local|staging|production|preview> [--exact]");
  process.exit(1);
}

/** The compose file creates the database; any other local Postgres gets it here. */
async function createLocalDatabase(connectionString: string) {
  const url = new URL(connectionString);
  const name = decodeURIComponent(url.pathname.slice(1));
  url.pathname = "/postgres";
  const client = new Client({ connectionString: url.href });
  await client.connect();
  try {
    const { rowCount } = await client.query("select 1 from pg_database where datname = $1", [name]);
    if (!rowCount) await client.query(`create database ${client.escapeIdentifier(name)}`);
  } finally {
    await client.end();
  }
}

try {
  const url = databaseUrl(environment);
  if (environment === "local") await createLocalDatabase(url);
  const applied = await applyMigrations(url, undefined, exact);
  console.log(
    applied.length > 0 ? `Applied to ${environment}: ${applied.join(", ")}` : `${environment} is up to date.`,
  );
} catch (error) {
  // Drizzle's message has only the statement; the reason is in the cause. Never print the whole
  // error: it may carry the connection string.
  for (let e = error; e instanceof Error; e = e.cause) console.error(e.message || (e as { code?: string }).code);
  process.exit(error instanceof MigrationMismatchError ? 3 : 1);
}
