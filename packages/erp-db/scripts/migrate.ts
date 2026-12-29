import { Client } from "pg";
import { databaseUrl, type Environment } from "../src/environments";
import { applyMigrations } from "../src/migrate";

const environment = process.argv[2] as Environment;
if (!["local", "staging", "production"].includes(environment)) {
  console.error("Usage: tsx scripts/migrate.ts <local|staging|production>");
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
  const applied = await applyMigrations(url);
  console.log(
    applied.length > 0 ? `Applied to ${environment}: ${applied.join(", ")}` : `${environment} is up to date.`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message || error : error);
  process.exit(1);
}
