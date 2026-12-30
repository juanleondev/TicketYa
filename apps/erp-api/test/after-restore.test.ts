import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { samples } from "@ticketya/contracts/samples";
import { createDb, type Database, schema } from "@ticketya/erp-db";
import { createTestDatabase, type TestDatabase } from "@ticketya/erp-db/testing";
import { and, eq } from "drizzle-orm";
import { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseKnownSales } from "../scripts/after-restore/ticketya";
import { systemBranches } from "../src/lib/branch-access";
import { inTransaction } from "../src/lib/transaction";
import type { DocumentType } from "../src/schemas/document-series";
import { createBranch } from "../src/services/branches";
import { deleteSeries, takeNumber } from "../src/services/document-series";
import { createTenant, writeAs } from "./helpers";

const { auditLog, documentSeries } = schema;

/** The answer of `wrangler d1 execute --json`. */
const answerOf = (rows: { tenant_id: string; status: object }[]) =>
  JSON.stringify([
    { results: rows.map((row) => ({ ...row, status: JSON.stringify(row.status) })), success: true, meta: {} },
  ]);

describe("after-restore numbers", () => {
  // These change every business of the database, so each test has its own.
  let database: TestDatabase;
  let pool: Pool;
  let db: Database;
  let dir: string;

  beforeEach(async () => {
    database = await createTestDatabase();
    pool = new Pool({ connectionString: database.url });
    db = createDb(pool);
    dir = mkdtempSync(path.join(tmpdir(), "after-restore-"));
  });
  afterEach(async () => {
    rmSync(dir, { recursive: true });
    await pool.end();
    await database.drop();
  });

  async function business() {
    const { tenantId } = await createTenant(db);
    const branch = await writeAs(db, tenantId, (w) => createBranch(w, { name: "A", establishmentCode: "0000" }));
    const take = (type: DocumentType) =>
      inTransaction(db, (tx) => takeNumber({ tx, tenantId, branches: systemBranches() }, branch.id, type));
    return { tenantId, branch, take };
  }
  const nextOf = async (tenantId: string) =>
    Object.fromEntries(
      (await db.select().from(documentSeries).where(eq(documentSeries.tenantId, tenantId))).map((row) => [
        row.series,
        row.nextNumber,
      ]),
    );

  /** The command itself, as a person runs it. */
  function run(args: string[], env: Record<string, string> = {}) {
    const cwd = fileURLToPath(new URL("..", import.meta.url));
    return new Promise<{ code: number; output: string }>((resolve) => {
      execFile(
        "node_modules/.bin/tsx",
        ["scripts/after-restore/index.ts", ...args],
        { cwd, env: { ...process.env, ERP_RESTORE_DATABASE_URL: database.url, ...env } },
        (error, stdout, stderr) => resolve({ code: Number(error?.code ?? 0), output: stdout + stderr }),
      );
    });
  }
  function salesFile(rows: { tenant_id: string; status: object }[]) {
    const file = path.join(dir, "sales.json");
    writeFileSync(file, answerOf(rows));
    return file;
  }
  const { data } = samples.documentAccepted;
  const issued = (series: string, number: number, creditNote?: { series: string; number: number }) => ({
    ...data,
    document: { ...data.document, series, number },
    creditNotes: creditNote
      ? samples.documentVoidedByCreditNote.data.creditNotes.map((note) => ({ ...note, ...creditNote }))
      : [],
  });

  it("moves every series past what TicketYa and people saw, and gives no number twice", async () => {
    const [one, two] = [await business(), await business()];
    for (let n = 0; n < 3; n++) await one.take("factura");
    const file = salesFile([
      { tenant_id: one.tenantId, status: issued("F001", 41, { series: "FC01", number: 7 }) },
      { tenant_id: one.tenantId, status: issued("F001", 12) },
      { tenant_id: two.tenantId, status: { ...data, document: null } },
    ]);
    const args = ["numbers", "--sales", file, "--skip", "100", "--seen", `${one.tenantId}/T001-9`];

    const before = await nextOf(one.tenantId);
    expect(await run(args)).toMatchObject({ code: 0, output: expect.stringContaining("Nothing was changed") });
    expect(await nextOf(one.tenantId)).toEqual(before);

    expect(await run([...args, "--apply"])).toMatchObject({ code: 0 });
    // B001 and BC01 too: the ERP may have given numbers that nobody saw.
    expect(await nextOf(one.tenantId)).toEqual({ F001: 142, FC01: 108, T001: 110, B001: 101, BC01: 101 });
    // What was seen of one business says nothing of another.
    expect(await nextOf(two.tenantId)).toEqual({ F001: 101, FC01: 101, T001: 101, B001: 101, BC01: 101 });
    expect(await one.take("factura")).toMatchObject({ series: "F001", number: 142 });
    const changes = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.tenantId, one.tenantId), eq(auditLog.action, "document_series.updated")));
    expect(changes).toHaveLength(5);
    expect(changes.every(({ userId }) => userId === null)).toBe(true);
  });

  it("takes the numbers of the damaged database when it can be read", async () => {
    const { tenantId, take } = await business();
    const damaged = await createTestDatabase();
    const damagedPool = new Pool({ connectionString: damaged.url });
    try {
      const old = createDb(damagedPool);
      await old.insert(schema.company).values({ tenantId, ruc: "20999999991", legalName: "Empresa de prueba" });
      const branch = await writeAs(old, tenantId, (w) => createBranch(w, { name: "A", establishmentCode: "0000" }));
      for (let n = 0; n < 5; n++) {
        await inTransaction(old, (tx) => takeNumber({ tx, tenantId, branches: systemBranches() }, branch.id, "boleta"));
      }
      const args = ["numbers", "--sales", salesFile([]), "--skip", "0", "--apply"];
      expect(await run(args, { ERP_DAMAGED_DATABASE_URL: damaged.url })).toMatchObject({ code: 0 });
    } finally {
      await damagedPool.end();
      await damaged.drop();
    }
    expect(await nextOf(tenantId)).toMatchObject({ B001: 6, F001: 1 });
    expect(await take("boleta")).toMatchObject({ number: 6 });
  });

  it("names the series that the copy does not have, and leaves alone a deleted one that nobody saw", async () => {
    const { tenantId } = await business();
    const [guides] = await db
      .select()
      .from(documentSeries)
      .where(and(eq(documentSeries.tenantId, tenantId), eq(documentSeries.series, "T001")));
    await writeAs(db, tenantId, (w) => deleteSeries(w, guides?.id ?? ""));
    const file = salesFile([{ tenant_id: tenantId, status: issued("F0A9", 30) }]);
    const { code, output } = await run(["numbers", "--sales", file, "--skip", "10", "--apply"]);
    expect(code).toBe(2);
    expect(output).toContain(`F0A9 of ${tenantId}: 41`);
    expect(await nextOf(tenantId)).toMatchObject({ T001: 1, F001: 11 });
  });

  it("stops at the last number SUNAT accepts", async () => {
    const { tenantId, take } = await business();
    const args = ["numbers", "--sales", salesFile([]), "--seen", `${tenantId}/F001-99999990`, "--apply"];
    expect(await run(args)).toMatchObject({ code: 0 });
    await expect(take("factura")).rejects.toThrow("ya no tiene números");
  });

  it("changes nothing with a file it cannot read, and never prints the connection or what the file says", async () => {
    const { tenantId } = await business();
    const file = salesFile([{ tenant_id: tenantId, status: { ...data, document: { name: "Rosa Secreta" } } }]);
    const wrong = await run(["numbers", "--sales", file, "--apply"]);
    expect(wrong).toMatchObject({ code: 1, output: expect.stringContaining("Row 1") });
    expect(wrong.output).not.toContain("Rosa");
    const url = "postgres://someone:hidden@127.0.0.1:1/erp";
    const down = await run(["numbers", "--sales", salesFile([]), "--apply"], { ERP_RESTORE_DATABASE_URL: url });
    expect(down.code).toBe(1);
    expect(down.output).not.toContain("hidden");
    expect(await run(["numbers"])).toMatchObject({ code: 1, output: expect.stringContaining("Usage") });
    expect(await nextOf(tenantId)).toMatchObject({ F001: 1 });
    expect(() => parseKnownSales("[]")).toThrow("not the answer");
  });
});
