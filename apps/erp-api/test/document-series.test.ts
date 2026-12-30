import { type Database, schema } from "@ticketya/erp-db";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { systemBranches } from "../src/lib/branch-access";
import { inTransaction } from "../src/lib/transaction";
import type { DocumentType } from "../src/schemas/document-series";
import { createBranch, updateBranch } from "../src/services/branches";
import { updateCompany } from "../src/services/company";
import { createSeries, deleteSeries, takeNumber, updateSeries } from "../src/services/document-series";
import { createTenant, useDb, writeAs } from "./helpers";

const { documentSeries } = schema;
const db = useDb();

async function setUp() {
  const { tenantId } = await createTenant(db);
  const add = (name: string, establishmentCode: string) =>
    writeAs(db, tenantId, (w) => createBranch(w, { name, establishmentCode }));
  const [first, second] = [await add("A", "0000"), await add("B", "0001")];
  const take = (branchId: string, type: DocumentType = "factura", on: Database = db) =>
    inTransaction(on, (tx) => takeNumber({ tx, tenantId, branches: systemBranches() }, branchId, type));
  const row = async (series: string) => {
    const [found] = await db
      .select()
      .from(documentSeries)
      .where(and(eq(documentSeries.tenantId, tenantId), eq(documentSeries.series, series)));
    if (!found) throw new Error(`no ${series}`);
    return found;
  };
  return { tenantId, first, second, take, row };
}

describe("takeNumber", () => {
  it("gives consecutive numbers without gaps or repeats to concurrent documents", async () => {
    const { first, second, take, row } = await setUp();
    const taken = await Promise.all(Array.from({ length: 30 }, () => take(first.id)));
    expect(taken.map(({ number }) => number).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 30 }, (_, i) => i + 1),
    );
    expect(new Set(taken.map(({ series }) => series))).toEqual(new Set(["F001"]));
    expect(await row("F001")).toMatchObject({ nextNumber: 31, lastNumber: 30 });
    expect(await take(second.id)).toMatchObject({ series: "F002", number: 1 });
    expect(await take(first.id, "boleta")).toMatchObject({ series: "B001", number: 1 });
  });

  it("gives the number back when the document is not saved", async () => {
    const { tenantId, first, take, row } = await setUp();
    const failing = inTransaction(db, async (tx) => {
      await takeNumber({ tx, tenantId, branches: systemBranches() }, first.id, "factura");
      throw new Error("not saved");
    });
    await expect(failing).rejects.toThrow("not saved");
    expect(await row("F001")).toMatchObject({ nextNumber: 1, lastNumber: null });
    expect(await take(first.id)).toMatchObject({ ruc: "20999999991", number: 1 });
  });

  it("stops at the last number SUNAT accepts", async () => {
    const { tenantId, first, take, row } = await setUp();
    const { id } = await row("F001");
    await writeAs(db, tenantId, (w) => updateSeries(w, id, { nextNumber: 99_999_999 }));
    expect(await take(first.id)).toMatchObject({ number: 99_999_999 });
    await expect(take(first.id)).rejects.toMatchObject({ status: 409 });
  });

  it("needs an active series, an active branch and the right tenant", async () => {
    const { tenantId, first, second, take, row } = await setUp();
    const other = await setUp();
    await expect(other.take(first.id)).rejects.toMatchObject({ status: 404 });
    const { id } = await row("F001");
    await writeAs(db, tenantId, (w) => updateSeries(w, id, { active: false }));
    await expect(take(first.id)).rejects.toMatchObject({
      status: 409,
      message: 'La sucursal "A" no tiene una serie activa de facturas.',
    });
    await writeAs(db, tenantId, (w) => updateBranch(w, second.id, { active: false }));
    await expect(take(second.id)).rejects.toMatchObject({ status: 409, message: 'La sucursal "B" está desactivada.' });
  });
});

describe("a series with documents", () => {
  it("cannot be deleted or go back, but can go forward or be replaced", async () => {
    const { tenantId, first, take, row } = await setUp();
    for (let n = 0; n < 3; n++) await take(first.id);
    const { id } = await row("F001");
    const update = (input: Parameters<typeof updateSeries>[2]) =>
      writeAs(db, tenantId, (w) => updateSeries(w, id, input));
    await expect(writeAs(db, tenantId, (w) => deleteSeries(w, id))).rejects.toMatchObject({ status: 409 });
    for (const nextNumber of [1, 3]) await expect(update({ nextNumber })).rejects.toMatchObject({ status: 409 });
    expect(await update({ nextNumber: 4 })).toMatchObject({ nextNumber: 4, lastNumber: 3 });
    expect(await update({ nextNumber: 10 })).toMatchObject({ nextNumber: 10, lastNumber: 3 });
    expect(await take(first.id)).toMatchObject({ number: 10 });
    await update({ active: false });
    const input = { branchId: first.id, type: "factura", series: "F010", nextNumber: 1 } as const;
    await writeAs(db, tenantId, (w) => createSeries(w, input));
    expect(await take(first.id)).toMatchObject({ series: "F010", number: 1 });
  });

  it("is protected by the database too", async () => {
    const { first, second, take, row } = await setUp();
    await take(first.id);
    const { id } = await row("F001");
    const changes = [
      { nextNumber: 1 },
      { lastNumber: null },
      { deletedAt: new Date() },
      { series: "F099" },
      { branchId: second.id },
    ];
    for (const change of changes) {
      const updating = db.update(documentSeries).set(change).where(eq(documentSeries.id, id));
      await expect(updating).rejects.toMatchObject({ cause: { code: "23001" } });
    }
    // The format, also for an unused one.
    const unused = db.update(documentSeries).set({ series: "B099" });
    await expect(unused.where(eq(documentSeries.id, (await row("F002")).id))).rejects.toMatchObject({
      cause: { code: "23514" },
    });
  });

  it("fixes the RUC of the company", async () => {
    const { tenantId, first, take } = await setUp();
    const update = (ruc: string, legalName = "A") => writeAs(db, tenantId, (w) => updateCompany(w, { ruc, legalName }));
    expect(await update("20999999992")).toMatchObject({ ruc: "20999999992" });
    await take(first.id);
    await expect(update("20999999993")).rejects.toMatchObject({ status: 409 });
    expect(await update("20999999992", "B")).toMatchObject({ legalName: "B" });
  });
});
