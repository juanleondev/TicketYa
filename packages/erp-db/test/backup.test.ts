import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client, Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../src";
import { backup, compare, type Manifest, restore } from "../src/backup";
import { seed } from "../src/seed";
import { createTestDatabase, type TestDatabase } from "../src/testing";

// Postgres in Docker does not bring its tools to the host. CI has them, and there they are required.
const hasTools = !!process.env.CI || spawnSync("pg_dump", ["--version"]).status === 0;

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
    "the sequence s is different",
  ]);
});
