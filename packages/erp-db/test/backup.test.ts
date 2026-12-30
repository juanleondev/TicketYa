import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client, Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../src";
import { backup, compare, type Manifest, restore, withoutData } from "../src/backup";
import { applyMigrations, MIGRATIONS_DIR } from "../src/migrate";
import { seed } from "../src/seed";
import { createTestDatabase, type TestDatabase } from "../src/testing";

// Postgres in Docker does not bring its tools to the host. CI has them, and there they are required.
const hasTools = !!process.env.CI || / 16\./.test(spawnSync("pg_dump", ["--version"], { encoding: "utf8" }).stdout);

describe.skipIf(!hasTools)("backup", () => {
  let source: TestDatabase;
  let target: TestDatabase;
  let dir: string;

  beforeEach(async () => {
    source = await createTestDatabase();
    target = await createTestDatabase({ migrate: false });
    dir = mkdtempSync(path.join(tmpdir(), "erp-backup-"));
    const pool = new Pool({ connectionString: source.url });
    await seed(createDb(pool));
    await pool.end();
  });

  afterEach(async () => {
    rmSync(dir, { recursive: true });
    await source.drop();
    await target.drop();
  });

  async function query(url: string, sql: string) {
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
      return (await client.query(sql)).rows;
    } finally {
      await client.end();
    }
  }

  it("restores every row, the protections and the applied migrations", async () => {
    const manifest = await backup(source.url, dir);
    expect(manifest.tables["public.company"]?.rows).toBeGreaterThan(0);
    expect(manifest.tables["drizzle.__drizzle_migrations"]?.rows).toBeGreaterThan(0);

    await restore(target.url, dir);
    const companies = "select * from company order by id";
    expect(await query(target.url, companies)).toEqual(await query(source.url, companies));
    await expect(query(target.url, "delete from company")).rejects.toThrow("DELETE is not allowed");
  });

  it("leaves out what is saved after it starts", async () => {
    await backup(source.url, dir);
    await query(source.url, "update company set legal_name = 'Later' ");
    await restore(target.url, dir);
    expect(await query(target.url, "select 1 from company where legal_name = 'Later'")).toEqual([]);
  });

  it("is right although a migration and new rows arrive while it runs", async () => {
    // A database migrated up to now, with one more migration to apply.
    const migrations = path.join(dir, "migrations");
    cpSync(MIGRATIONS_DIR, migrations, { recursive: true });
    const journal = JSON.parse(readFileSync(path.join(migrations, "meta/_journal.json"), "utf8"));
    const last = journal.entries.at(-1);
    journal.entries.push({ ...last, idx: last.idx + 1, when: last.when + 1, tag: "later" });
    writeFileSync(path.join(migrations, "meta/_journal.json"), JSON.stringify(journal));
    writeFileSync(path.join(migrations, "later.sql"), "alter table company add column later text;");

    const files = path.join(dir, "copy");
    const finished: string[] = [];
    const running = backup(source.url, files).then(() => finished.push("backup"));
    const dumping = async () => {
      while (!existsSync(path.join(files, "erp.dump"))) await new Promise((resolve) => setTimeout(resolve, 5));
    };
    await Promise.race([dumping(), running]);
    await expect(applyMigrations(source.url, migrations, "10ms")).rejects.toThrow("a backup");
    await query(source.url, "select nextval('drizzle.__drizzle_migrations_id_seq')");
    await query(source.url, "update company set legal_name = 'Later'");
    const migrating = applyMigrations(source.url, migrations).then(() => finished.push("migration"));
    await Promise.all([running, migrating]);
    expect(finished).toEqual(["backup", "migration"]);
    await restore(target.url, files);
  });

  it("never loads over a database with tables", async () => {
    await backup(source.url, dir);
    await expect(restore(source.url, dir)).rejects.toThrow("not empty");
  });

  it("refuses to back up an empty database", async () => {
    await expect(backup(target.url, dir)).rejects.toThrow("no tables");
  });

  it("fails when the restored data is not the backup's", async () => {
    await backup(source.url, dir);
    const file = path.join(dir, "manifest.json");
    const manifest: Manifest = JSON.parse(readFileSync(file, "utf8"));
    const company = manifest.tables["public.company"];
    if (!company) throw new Error("no company");
    company.hash = "1";
    writeFileSync(file, JSON.stringify(manifest));
    await expect(restore(target.url, dir)).rejects.toThrow("public.company has different data");
  });

  it("fails and loads nothing when the file is damaged", async () => {
    await backup(source.url, dir);
    const file = path.join(dir, "erp.dump");
    writeFileSync(file, readFileSync(file).subarray(0, -2000));
    await expect(restore(target.url, dir)).rejects.toThrow("pg_restore failed");
    expect(await query(target.url, "select to_regclass('public.company') as name")).toEqual([{ name: null }]);
  });

  it("asks for the roles with permissions, or creates them on a throwaway server", async () => {
    const role = `erp_test_role_${Date.now()}`;
    await query(source.url, `create role ${role}; grant select on company to ${role}`);
    const manifest = await backup(source.url, dir);
    expect(manifest.roles).toContain(role);
    await query(source.url, `drop owned by ${role}; drop role ${role}`);
    await expect(restore(target.url, dir)).rejects.toThrow(role);
    await restore(target.url, dir, { createRoles: true });
    expect(await query(target.url, `select has_table_privilege('${role}', 'company', 'select') as ok`)).toEqual([
      { ok: true },
    ]);
    await query(target.url, `drop owned by ${role}; drop role ${role}`);
  });

  // In Neon the owner is not a superuser, and every database has default privileges of Neon's role.
  it("restores as an owner like Neon's", async () => {
    const id = Date.now();
    const [app, owner] = [`erp_test_app_${id}`, `erp_test_owner_${id}`];
    const database = new URL(target.url).pathname.slice(1);
    const existed = (await query(source.url, "select 1 from pg_roles where rolname = 'cloud_admin'")).length > 0;
    if (!existed) await query(source.url, "create role cloud_admin");
    try {
      await query(
        source.url,
        `create role ${app}; create role ${owner} login createrole password 'x';
        alter default privileges for role cloud_admin in schema public grant all on tables to ${owner};
        alter default privileges in schema public grant select on tables to ${app};
        alter database "${database}" owner to ${owner}`,
      );
      const manifest = await backup(source.url, dir);
      expect(manifest.roles).not.toContain("cloud_admin");
      const url = new URL(target.url);
      [url.username, url.password] = [owner, "x"];
      // The role that runs the migrations is the owner itself in Neon.
      const migrator = new URL(source.url).username;
      await query(source.url, `grant ${migrator} to ${owner}`);
      await restore(url.href, dir);
    } finally {
      await query(target.url, `drop owned by ${owner}, ${app}`);
      await query(
        source.url,
        `alter database "${database}" owner to current_user; drop owned by ${owner}, ${app}, cloud_admin;
        drop role ${owner}; drop role ${app}`,
      );
      if (!existed) await query(source.url, "drop role cloud_admin");
    }
  });
});

it("prints nothing of the rows that Postgres rejects", () => {
  const output = [
    "pg_restore: while PROCESSING TOC:",
    "pg_restore: from TOC entry 3521; 0 16500 TABLE DATA party erp",
    'pg_restore: error: COPY failed for table "party": ERROR:  new row violates check constraint "party_check"',
    "DETAIL:  Failing row contains (Made-up Name, 45678912).",
    'CONTEXT:  COPY party, line 1: "Made-up Name"',
    'pg_dump: error: could not translate host name "ep-x.neon.tech" to address',
    'pg_dump: error: connection to server at "ep-x.neon.tech" (10.0.0.1), port 5432 failed: timeout',
  ].join("\n");
  expect(withoutData(output)).toContain('COPY failed for table "party"');
  expect(withoutData(output)).not.toMatch(/Made-up|45678912|neon|10\.0/);
});

it("compares tables, rows and sequences", () => {
  const manifest = (tables: Manifest["tables"], sequences = {}): Manifest => ({
    startedAt: "",
    roles: [],
    tables,
    sequences,
  });
  const a = manifest({ x: { rows: 1, hash: "1" }, y: { rows: 1, hash: "1" } }, { s: "5" });
  expect(compare(a, a)).toEqual([]);
  expect(compare(a, manifest({ x: { rows: 2, hash: "1" }, z: { rows: 0, hash: "0" } }, { s: "4" }))).toEqual([
    "x has a different number of rows",
    "y is only in the backup",
    "z is only in the database",
    "the sequence s is missing or went back",
  ]);
});
