import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client, Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDb, schema } from "../src";
import { applyMigrations, findProblems, MIGRATIONS_DIR, MigrationMismatchError, readJournal } from "../src/migrate";
import { seed } from "../src/seed";
import { createTestDatabase, type TestDatabase } from "../src/testing";

/** Migrations reviewed by hand: they match the pattern below but lose nothing. Tag and reason. */
const REVIEWED: Record<string, string> = {};

/** Statements that can lose data or remove a protection, including a change of type (it may round). */
function destructiveStatements(file: string): string[] {
  const forbidden =
    /\bdrop\s+(?!constraint\b|index\b|default\b|not\s+null\b|expression\b)|\bcascade\b|\balter\s+(column\s+)?"?\w+"?\s+(set\s+data\s+)?type\b|\bdisable\s+trigger\b|\bdelete\s+from\b|\btruncate\s+(?!on\b)|\bon\s+delete\s+set\b/i;
  return file
    .split("--> statement-breakpoint")
    .map((statement) => statement.replace(/--.*$/gm, "").trim())
    .filter((statement) => forbidden.test(statement));
}

let database: TestDatabase;
let dir: string;

beforeEach(async () => {
  database = await createTestDatabase({ migrate: false });
  dir = mkdtempSync(path.join(tmpdir(), "erp-migrations-"));
  cpSync(MIGRATIONS_DIR, dir, { recursive: true });
});

afterEach(async () => {
  rmSync(dir, { recursive: true });
  await database.drop();
});

function writeJournal(entries: ReturnType<typeof readJournal>) {
  const file = path.join(dir, "meta/_journal.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), entries }));
}

async function seedTwice() {
  const pool = new Pool({ connectionString: database.url });
  try {
    const db = createDb(pool);
    await seed(db);
    await seed(db);
    return await db.select().from(schema.company);
  } finally {
    await pool.end();
  }
}

describe("migrations", () => {
  it("apply to an empty database, once, and accept the seed", async () => {
    const tags = readJournal().map((entry) => entry.tag);
    expect(await applyMigrations(database.url)).toEqual(tags);
    expect(await applyMigrations(database.url)).toEqual([]);
    expect(await seedTwice()).toHaveLength(2);
  });

  it("apply to the previous version", async () => {
    const journal = readJournal();
    writeJournal(journal.slice(0, -1));
    await applyMigrations(database.url, dir);
    expect(await applyMigrations(database.url)).toEqual([journal.at(-1)?.tag]);
  });

  it("run once when two deploys start together", async () => {
    const runs = await Promise.all([applyMigrations(database.url), applyMigrations(database.url)]);
    expect(runs.map((tags) => tags.length).sort()).toEqual([0, readJournal().length]);
  });

  it("stop when a migration is older than the last one applied", async () => {
    const journal = readJournal();
    const [first, ...rest] = journal;
    if (!first) throw new Error("no migrations");
    await applyMigrations(database.url);
    writeFileSync(path.join(dir, "late.sql"), "select 1");
    writeJournal([first, { ...first, tag: "late", when: first.when + 1 }, ...rest]);
    await expect(applyMigrations(database.url, dir)).rejects.toThrow("late is older than the last applied migration");
  });

  it("stop when an applied migration was replaced by a regenerated copy", async () => {
    await applyMigrations(database.url);
    const journal = readJournal();
    const last = journal.at(-1);
    if (!last) throw new Error("no migrations");
    writeJournal([...journal.slice(0, -1), { ...last, when: last.when + 1 }]);
    await expect(applyMigrations(database.url, dir)).rejects.toThrow(`${last.when} is missing from the journal`);
  });

  it("accept an older release deployed again", async () => {
    await applyMigrations(database.url);
    writeJournal(readJournal().slice(0, -1));
    expect(await applyMigrations(database.url, dir)).toEqual([]);
    // A preview wants to know: the pull request removed a migration it had.
    await expect(applyMigrations(database.url, dir, true)).rejects.toThrow(MigrationMismatchError);
  });

  it("stop when an applied migration was edited", async () => {
    await applyMigrations(database.url);
    const tag = readJournal()[0]?.tag;
    writeFileSync(path.join(dir, `${tag}.sql`), "select 1");
    await expect(applyMigrations(database.url, dir)).rejects.toThrow(`${tag} changed after it was applied`);
  });

  it("leave nothing behind when one fails", async () => {
    const journal = readJournal();
    writeFileSync(path.join(dir, "broken.sql"), "create table half (id int);--> statement-breakpoint\nselect 1/0");
    writeJournal([...journal, { ...journal[0], tag: "broken", when: Date.now() * 2 }]);
    await expect(applyMigrations(database.url, dir)).rejects.toThrow();
    const client = new Client({ connectionString: database.url });
    await client.connect();
    const { rows } = await client.query("select count(*)::int as n from pg_tables where schemaname = 'public'");
    await client.end();
    expect(rows[0].n).toBe(0);
  });
});

describe("migration files", () => {
  it("are in order and all listed in the journal", () => {
    expect(findProblems(readJournal(), new Map())).toEqual([]);
    const files = readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith(".sql"));
    expect(files.sort()).toEqual(
      readJournal()
        .map((entry) => `${entry.tag}.sql`)
        .sort(),
    );
  });

  it.each(readJournal().map((entry) => entry.tag))("%s loses no data", (tag) => {
    const file = readFileSync(path.join(MIGRATIONS_DIR, `${tag}.sql`), "utf8");
    expect(REVIEWED[tag] ? [] : destructiveStatements(file)).toEqual([]);
  });

  it.each([
    'DROP TABLE "product"',
    'ALTER TABLE "product" DROP COLUMN "sku"',
    'ALTER TABLE "product" DROP "sku"',
    'ALTER TABLE "product" ALTER COLUMN "cost" SET DATA TYPE numeric(14, 2)',
    'ALTER TABLE "product" ALTER "cost" TYPE int',
    'DROP TYPE "status" CASCADE',
    'DELETE FROM "product"',
    'TRUNCATE "product"',
    'ALTER TABLE "product" DISABLE TRIGGER ALL',
    'ALTER TABLE "a" ADD CONSTRAINT "b" FOREIGN KEY ("c") REFERENCES "d"("e") ON DELETE cascade',
  ])("rejects: %s", (statement) => {
    expect(destructiveStatements(`${statement};`)).toHaveLength(1);
  });

  it("accepts what loses no data", () => {
    const file = `ALTER TABLE "p" DROP CONSTRAINT "x";--> statement-breakpoint
      DROP INDEX "y";--> statement-breakpoint
      ALTER TABLE "p" ALTER COLUMN "z" DROP NOT NULL;--> statement-breakpoint
      ALTER TABLE "p" ALTER COLUMN "z" DROP DEFAULT;--> statement-breakpoint
      CREATE TYPE "public"."status" AS ENUM('a');--> statement-breakpoint
      ALTER TYPE "public"."status" ADD VALUE 'b';--> statement-breakpoint
      CREATE TABLE "q" ("type" text NOT NULL);`;
    expect(destructiveStatements(file)).toEqual([]);
  });
});
