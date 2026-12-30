import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { MIGRATION_LOCK } from "./migrate";

/** What a table held when the backup was taken. */
interface TableFingerprint {
  rows: number;
  /** Does not depend on the order of the rows. */
  hash: string;
}

export interface Manifest {
  /** When the backup started: everything saved later is not in it. */
  startedAt: string;
  /** Roles the dump gives permissions to. They must exist where it is restored. */
  roles: string[];
  tables: Record<string, TableFingerprint>;
  /** Value of each sequence. */
  sequences: Record<string, string | null>;
}

const DUMP = "erp.dump";
const MANIFEST = "manifest.json";
const USER_SCHEMAS = `n.nspname not in ('pg_catalog', 'information_schema') and n.nspname !~ '^pg_'`;

/** Neon's own role. Its default privileges are in every database there, and nobody else may set them. */
const NEON_ADMIN = "cloud_admin";

/** The tools of another version write settings that the server does not know. */
async function checkVersion(client: Client) {
  const { rows } = await client.query("select current_setting('server_version_num')::int / 10000 as major");
  const { stdout } = spawnSync("pg_dump", ["--version"], { encoding: "utf8" });
  const tools = stdout?.match(/ (\d+)/)?.[1];
  if (tools !== String(rows[0].major)) {
    throw new Error(`Install the Postgres ${rows[0].major} client tools: this computer has ${tools ?? "none"}.`);
  }
}

/**
 * Runs a Postgres tool. The connection goes in the environment: other processes can read arguments.
 * In CI the log is public and Postgres quotes the rows it rejects, so only the names of the objects
 * that fail are printed.
 */
async function run(command: string, args: string[], connectionString: string) {
  const { host, port, user, password, database } = new Client({ connectionString });
  const { searchParams } = new URL(connectionString);
  const sslmode = searchParams.get("sslmode");
  const channelBinding = searchParams.get("channel_binding");
  const env = {
    ...process.env,
    PGHOST: host,
    PGPORT: String(port),
    PGUSER: user,
    PGPASSWORD: password ?? "",
    PGDATABASE: database,
    ...(sslmode && { PGSSLMODE: sslmode }),
    // Verify with the certificates of the system, like Node; by default libpq wants a file.
    ...(sslmode === "verify-full" && { PGSSLROOTCERT: process.env.PGSSLROOTCERT ?? "system" }),
    ...(channelBinding && { PGCHANNELBINDING: channelBinding }),
  };
  const child = spawn(command, args, { env, stdio: ["ignore", "inherit", "pipe"] });
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", (text) => {
    errors += text;
  });
  const code = await new Promise((resolve, reject) => child.on("error", reject).on("close", resolve));
  if (errors) console.error(process.env.CI ? withoutData(errors) : errors.trimEnd());
  if (code !== 0) throw new Error(`${command} failed (${code})`);
}

/** Of the output of a Postgres tool, the lines it writes itself, without what the server answered. */
export function withoutData(output: string): string {
  return output
    .split("\n")
    .filter((line) => /^pg_(dump|restore): /.test(line))
    .map((line) =>
      line
        .replace(/ (at|host name) "[^"]*"( \([^)]*\))?/, "")
        .replace(/(ERROR|FATAL): .*/, "$1 (run it outside CI to see the details)"),
    )
    .join("\n");
}

async function withClient<T>(connectionString: string, use: (client: Client) => Promise<T>): Promise<T> {
  // Nothing travels on the connection of the snapshot while pg_dump works.
  const client = new Client({ connectionString, keepAlive: true, keepAliveInitialDelayMillis: 60_000 });
  // Without this a lost connection ends the process; with it, the next query fails.
  client.on("error", () => {});
  await client.connect();
  try {
    // Neon closes a transaction that waits 5 minutes, and the one of the snapshot waits for pg_dump.
    // Not forever: if this computer disappears, its lock would block the migrations.
    await client.query("set idle_in_transaction_session_timeout = '45min'");
    // The text of a row depends on these; make it the same on both servers.
    await client.query("set timezone = 'UTC'; set datestyle = 'ISO, YMD'; set extra_float_digits = 1");
    return await use(client);
  } finally {
    await client.end();
  }
}

/** Reads every row of every table, so two databases with the same result hold the same data. */
async function fingerprint(
  client: Client,
  kinds: "r" | "S" | "rS" = "rS",
): Promise<Pick<Manifest, "tables" | "sequences">> {
  const { rows: relations } = await client.query(
    `
    select format('%I.%I', n.nspname, c.relname) as name, c.relkind as kind
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind = any(string_to_array($1, null)::"char"[]) and ${USER_SCHEMAS} order by 1`,
    [kinds],
  );
  const tables: Manifest["tables"] = {};
  const sequences: Manifest["sequences"] = {};
  for (const { name, kind } of relations) {
    if (kind === "S") {
      const { rows } = await client.query(`select case when is_called then last_value end::text as value from ${name}`);
      sequences[name] = rows[0].value;
      continue;
    }
    // The sum of half the md5 of each row: no need to sort or to hold the table in memory.
    const { rows } = await client.query(`
      select count(*)::int as rows, coalesce(sum(('x' || left(md5(t::text), 16))::bit(64)::bigint), 0)::text as hash
      from ${name} t`);
    tables[name] = rows[0];
  }
  return { tables, sequences };
}

/** Owners and roles with permissions, which `pg_dump` mentions but does not create. */
async function rolesOf(client: Client): Promise<string[]> {
  const { rows } = await client.query(`
    with default_acl as (
      select * from pg_default_acl where pg_get_userbyid(defaclrole) <> '${NEON_ADMIN}'
    ), permission as (
      select c.relacl as acl from pg_class c join pg_namespace n on n.oid = c.relnamespace where ${USER_SCHEMAS}
      union all select n.nspacl from pg_namespace n where ${USER_SCHEMAS}
      union all select defaclacl from default_acl
    ), role as (
      select a.grantee as oid from permission, aclexplode(acl) a
      union select a.grantor from permission, aclexplode(acl) a
      union select defaclrole from default_acl
    )
    select rolname as name from pg_roles join role using (oid) where rolname !~ '^pg_' order by 1`);
  return rows.map((row) => row.name);
}

/** Writes the dump and its manifest, both from the same instant, in `dir`. */
export async function backup(connectionString: string, dir: string): Promise<Manifest> {
  mkdirSync(dir, { recursive: true });
  return withClient(connectionString, async (client) => {
    await checkVersion(client);
    // No migration may run until the end, or the dump and the manifest could have different columns.
    // Not with table locks: pg_dump would wait for the migration, and the migration for this.
    await client.query("select pg_advisory_lock_shared($1)", [MIGRATION_LOCK]);
    await client.query("begin isolation level repeatable read read only");
    const { rows } = await client.query("select pg_export_snapshot() as snapshot, now() as started_at");
    // Sequences ignore the snapshot: read before the dump, their value can only be lower than its.
    const { sequences } = await fingerprint(client, "S");
    await run(
      "pg_dump",
      ["--format=custom", `--snapshot=${rows[0].snapshot}`, `--file=${path.join(dir, DUMP)}`],
      connectionString,
    );
    const manifest = {
      startedAt: rows[0].started_at.toISOString(),
      roles: await rolesOf(client),
      tables: (await fingerprint(client, "r")).tables,
      sequences,
    };
    await client.query("commit");
    if (Object.keys(manifest.tables).length === 0) throw new Error("The database has no tables: nothing to back up.");
    writeFileSync(path.join(dir, MANIFEST), JSON.stringify(manifest, null, 2));
    return manifest;
  });
}

/** Differences between a backup and a database. Never says how many rows: CI logs are public. */
export function compare(expected: Manifest, actual: Pick<Manifest, "tables" | "sequences">): string[] {
  const differences: string[] = [];
  for (const name of new Set([...Object.keys(expected.tables), ...Object.keys(actual.tables)])) {
    const before = expected.tables[name];
    const after = actual.tables[name];
    if (!before || !after) differences.push(`${name} is only in ${before ? "the backup" : "the database"}`);
    else if (before.rows !== after.rows) differences.push(`${name} has a different number of rows`);
    else if (before.hash !== after.hash) differences.push(`${name} has different data`);
  }
  for (const name of new Set([...Object.keys(expected.sequences), ...Object.keys(actual.sequences)])) {
    const [before, after] = [expected.sequences[name], actual.sequences[name]];
    if (before === undefined || after === undefined || BigInt(after ?? 0) < BigInt(before ?? 0)) {
      differences.push(`the sequence ${name} is missing or went back`);
    }
  }
  return differences;
}

/**
 * Loads a backup into an empty database, all or nothing, and compares every table with what it
 * held. `createRoles` is for a throwaway server: in a real one the roles need a password.
 */
export async function restore(
  connectionString: string,
  dir: string,
  options: { createRoles?: boolean } = {},
): Promise<Manifest> {
  const manifest: Manifest = JSON.parse(readFileSync(path.join(dir, MANIFEST), "utf8"));
  await withClient(connectionString, async (client) => {
    await checkVersion(client);
    const { rowCount } = await client.query(`
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p', 'v', 'm', 'S') and ${USER_SCHEMAS} limit 1`);
    if (rowCount) throw new Error("The database is not empty. Restore into a new one; never over the current data.");
    const { rows } = await client.query("select rolname as name from pg_roles");
    const existing = new Set(rows.map((row) => row.name));
    const missing = manifest.roles.filter((role) => !existing.has(role));
    if (missing.length > 0 && !options.createRoles) {
      throw new Error(`Create these roles first: ${missing.join(", ")} (see packages/erp-db/README.md).`);
    }
    // Being a member of them is what lets a role that is not a superuser restore their permissions.
    await client.query("set createrole_self_grant = 'set, inherit'");
    for (const role of missing) await client.query(`create role ${client.escapeIdentifier(role)} nologin`);
  });
  const dump = path.join(dir, DUMP);
  const contents = spawnSync("pg_restore", ["--list", dump], { encoding: "utf8" });
  if (contents.status !== 0) throw new Error("pg_restore failed: the file is damaged.");
  const list = path.join(dir, "restore.list");
  const isNeons = (line: string) => line.includes(" DEFAULT ACL ") && line.endsWith(` ${NEON_ADMIN}`);
  writeFileSync(
    list,
    contents.stdout
      .split("\n")
      .filter((line) => !isNeons(line))
      .join("\n"),
  );
  await run(
    "pg_restore",
    [
      `--use-list=${list}`,
      "--no-owner",
      "--exit-on-error",
      "--single-transaction",
      `--dbname=${new Client({ connectionString }).database}`,
      dump,
    ],
    connectionString,
  );
  const differences = compare(manifest, await withClient(connectionString, fingerprint));
  if (differences.length > 0) throw new Error(`The restored data is not the backup's:\n- ${differences.join("\n- ")}`);
  return manifest;
}
