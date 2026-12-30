import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { schema } from "@ticketya/erp-db";
import { and, asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { BranchAccess } from "../src/lib/branch-access";
import type { Write } from "../src/lib/write";
import { createBranch, updateBranch } from "../src/services/branches";
import { units } from "../src/services/product-catalogs";
import { createProduct, deleteProduct, recordLastCosts, updateProduct } from "../src/services/products";
import { movedBetween, moveStock, reverseStock, type StockLine, type StockSource } from "../src/services/stock";
import { applyCount, saveCountLines, startCount } from "../src/services/stock-counts";
import { checkStock } from "../src/services/stock-reads";
import { receiveTransfer, sendTransfer } from "../src/services/stock-transfers";
import { updateWarehouse } from "../src/services/warehouses";
import { createTenant, useDb, writeAs } from "./helpers";

const { company, stockBalance, stockCountLine, stockMovement, warehouse } = schema;
const db = useDb();

async function setUp() {
  const { tenantId } = await createTenant(db);
  const as = <T>(run: (w: Write) => Promise<T>) => writeAs(db, tenantId, run);
  const addBranch = async (name: string, establishmentCode: string) => {
    const { id } = await as((w) => createBranch(w, { name, establishmentCode }));
    const [row] = await db.select().from(warehouse).where(eq(warehouse.branchId, id));
    if (!row) throw new Error("no warehouse");
    return { id, warehouseId: row.id };
  };
  const [main, north] = [await addBranch("Centro", "0000"), await addBranch("Norte", "0001")];
  const unit = await as((w) => units.create(w, { name: "Unidad", sunatCode: "NIU" }));
  const add = async (name: string) => (await as((w) => createProduct(w, ["owner"], { name, unitId: unit.id }))).id;
  const [a, b] = [await add("Clavo"), await add("Tubo")];
  const line = (reason: StockLine["reason"], quantity: string, more: Partial<StockLine> = {}): StockLine => ({
    line: "1",
    productId: a,
    warehouseId: main.warehouseId,
    reason,
    quantity,
    ...more,
  });
  const document = (type: StockSource["type"] = "sales_document"): StockSource => ({ type, id: randomUUID() });
  const move = (source: StockSource, lines: StockLine[], options = {}) =>
    as((w) => moveStock(w, source, lines, options));
  const buy = (quantity: string, more: Partial<StockLine> = {}) =>
    move(document("purchase"), [line("purchase", quantity, more)]);
  const left = async (productId = a, warehouseId = main.warehouseId) => {
    const [row] = await db
      .select()
      .from(stockBalance)
      .where(and(eq(stockBalance.productId, productId), eq(stockBalance.warehouseId, warehouseId)));
    return row?.quantity;
  };
  const history = (productId = a) =>
    db.select().from(stockMovement).where(eq(stockMovement.productId, productId)).orderBy(asc(stockMovement.sequence));
  /** Balances are the sum of the movements, numbered without gaps. */
  const verify = async () => {
    const balances = await db.select().from(stockBalance).where(eq(stockBalance.tenantId, tenantId));
    for (const row of balances) {
      const rows = (await history(row.productId)).filter((move) => move.warehouseId === row.warehouseId);
      expect(rows.map((move) => move.sequence)).toEqual(rows.map((_, index) => index + 1));
      let total = 0;
      for (const move of rows) {
        total += Number(move.quantity) * 1e4;
        expect(Math.round(total)).toBe(Math.round(Number(move.balance) * 1e4));
      }
      expect(row.lastSequence).toBe(rows.length);
      expect(Math.round(total)).toBe(Math.round(Number(row.quantity) * 1e4));
    }
  };
  return { tenantId, as, main, north, unit, a, b, line, document, move, buy, left, history, verify };
}

describe("moveStock", () => {
  it("saves the movement, with its copies, and the balance", async () => {
    const { tenantId, as, main, a, line, document, move, buy, left, history, verify } = await setUp();
    await as((w) => recordLastCosts(w, new Map([[a, { pen: "3.5", usd: null }]])));
    await buy("10.5", { unitCost: "3.1234567" });
    const occurredAt = new Date("2026-01-02T03:04:05.678Z");
    const sale = { ...document(), occurredAt };
    expect(await move(sale, [line("sale", "4")])).toMatchObject({ shortages: [], movements: [{ balance: "6.5000" }] });
    expect(await left()).toBe("6.5000");
    expect(await history()).toMatchObject([
      { quantity: "10.5000", balance: "10.5000", unitCost: "3.1234567", reason: "purchase", sequence: 1 },
      {
        tenantId,
        warehouseId: main.warehouseId,
        quantity: "-4.0000",
        balance: "6.5000",
        unitCost: "3.5000000",
        unitName: "Unidad",
        unitSunatCode: "NIU",
        sourceType: "sales_document",
        sourceId: sale.id,
        sourceLine: "1",
        reversesId: null,
        userId: "u",
        occurredAt,
        sequence: 2,
      },
    ]);
    await verify();
  });

  it("several lines of the same product, and none", async () => {
    const { b, line, document, move, left, verify } = await setUp();
    const { movements } = await move(document("purchase"), [
      line("purchase", "1"),
      line("purchase", "5", { line: "2", productId: b }),
      line("purchase", "2.0001", { line: "3" }),
    ]);
    expect(movements.map((row) => row.sequence)).toEqual([1, 1, 2]);
    expect([await left(), await left(b)]).toEqual(["3.0001", "5.0000"]);
    expect(await move(document(), [])).toEqual({ movements: [], shortages: [] });
    await verify();
  });

  it("a line moves stock once, also when both requests arrive together", async () => {
    const { line, document, move, buy, left, history, verify } = await setUp();
    await buy("10");
    const sale = document();
    const again = { status: 409, message: "Este documento ya movió el stock." };
    const results = await Promise.allSettled([1, 2, 3].map(() => move(sale, [line("sale", "4")])));
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    for (const result of results) if (result.status === "rejected") expect(result.reason).toMatchObject(again);
    await expect(move(sale, [line("sale", "1")])).rejects.toMatchObject(again);
    // Another line of it is another thing.
    await move(sale, [line("sale", "1", { line: "2" })]);
    expect(await left()).toBe("5.0000");
    expect(await history()).toHaveLength(3);
    await verify();
  });

  it("simultaneous sales leave the right balance, whatever the order of their lines", async () => {
    const { b, line, document, move, left, history, verify } = await setUp();
    // Also the first movements of all, when there is no balance to lock yet.
    const lines = [line("sale", "1"), line("sale", "2", { line: "2", productId: b })];
    await Promise.all(Array.from({ length: 12 }, (_, i) => move(document(), i % 2 ? lines : [...lines].reverse())));
    expect([await left(), await left(b)]).toEqual(["-12.0000", "-24.0000"]);
    expect(await history()).toHaveLength(12);
    await verify();
  });

  it("branches do not touch each other's stock", async () => {
    const { a, north, line, document, move, buy, left, verify } = await setUp();
    const there = { warehouseId: north.warehouseId };
    await Promise.all([buy("10"), buy("20", there)]);
    await Promise.all(
      [1, 2, 3].flatMap(() => [move(document(), [line("sale", "1")]), move(document(), [line("sale", "2", there)])]),
    );
    expect([await left(), await left(a, north.warehouseId)]).toEqual(["7.0000", "14.0000"]);
    await verify();
  });

  it("an error in one line leaves nothing", async () => {
    const { line, document, move, left, history } = await setUp();
    const bad = line("purchase", "1", { line: "2", productId: randomUUID() });
    await expect(move(document("purchase"), [line("purchase", "1"), bad])).rejects.toMatchObject({ status: 404 });
    const nowhere = line("purchase", "1", { line: "2", warehouseId: randomUUID() });
    await expect(move(document("purchase"), [line("purchase", "1"), nowhere])).rejects.toMatchObject({ status: 404 });
    expect(await left()).toBeUndefined();
    expect(await history()).toEqual([]);
  });

  it("refuses quantities that are a mistake of the caller", async () => {
    const { line, document, move } = await setUp();
    for (const [reason, quantity] of [
      ["sale", "-1"],
      ["purchase", "0"],
      ["purchase", "0.00001"],
    ] as const) {
      await expect(move(document(), [line(reason, quantity)])).rejects.toThrow(/quantity/);
    }
    await move(document("adjustment"), [line("adjustment", "-2")]);
    const count = [line("count", "3"), line("count", "0", { line: "2" })];
    expect((await move(document("stock_count"), count)).movements).toHaveLength(1);
  });

  it("accepts ids in upper case, and no user", async () => {
    const { tenantId, a, main, line, document } = await setUp();
    const upper = line("sale", "1", { productId: a.toUpperCase(), warehouseId: main.warehouseId.toUpperCase() });
    const { movements } = await writeAs(db, tenantId, (w) => moveStock({ ...w, userId: null }, document(), [upper]));
    expect(movements).toMatchObject([{ productId: a, userId: null }]);
  });

  it("needs write access to the branch, and a warehouse of the same business", async () => {
    const { tenantId, main, north, line, document, move } = await setUp();
    const [sale, other] = [[line("sale", "1")], await setUp()];
    const as = (branches: BranchAccess) =>
      writeAs(db, tenantId, (w) => moveStock({ ...w, branches }, document(), sale));
    await expect(as(new BranchAccess({ read: [north.id], write: [north.id] }))).rejects.toMatchObject({ status: 403 });
    await expect(as(new BranchAccess({ read: "all", write: [] }))).rejects.toMatchObject({ status: 403 });
    expect((await as(new BranchAccess({ read: [main.id], write: [main.id] }))).movements).toHaveLength(1);
    const foreign = line("sale", "1", { warehouseId: other.main.warehouseId });
    await expect(move(document(), [foreign])).rejects.toMatchObject({ status: 404 });
    await expect(move(document(), [line("sale", "1", { productId: other.a })])).rejects.toMatchObject({ status: 404 });
  });
});

describe("selling without stock", () => {
  it("warns by default", async () => {
    const { a, b, main, line, document, move, buy } = await setUp();
    await buy("1");
    const lines = [line("sale", "3"), line("purchase", "1", { line: "2", productId: b })];
    expect((await move(document(), lines)).shortages).toEqual([
      { productId: a, warehouseId: main.warehouseId, balance: "-2.0000" },
    ]);
    // Receiving goods is no reason to warn, even if some are still missing.
    expect((await buy("1")).shortages).toEqual([]);
  });

  it("is refused if the company says so, except for what already happened", async () => {
    const { tenantId, a, north, line, document, move, buy, left, verify } = await setUp();
    await db.update(company).set({ allowNegativeStock: false }).where(eq(company.tenantId, tenantId));
    await buy("2.5");
    const sale = (quantity: string) => move(document(), [line("sale", quantity)]);
    const message = 'No hay stock suficiente de "Clavo" en "Almacén principal": hay 2.5 y necesitas 3.';
    await expect(sale("3")).rejects.toMatchObject({ status: 409, message });
    await buy("8", { warehouseId: north.warehouseId });
    await expect(sale("3")).rejects.toMatchObject({
      message: `${message} En otros almacenes hay 8: puedes pedir un traslado.`,
    });
    // Together they do not fit, and only one is saved.
    const both = await Promise.allSettled([sale("2"), sale("2")]);
    expect(both.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await left()).toBe("0.5000");
    const late = await move(document("sale_note"), [line("sale", "1")], { alreadyHappened: true });
    expect(late.shortages).toMatchObject([{ productId: a, balance: "-0.5000" }]);
    await move(document("stock_count"), [line("count", "-1")]);
    await verify();
  });

  it("looks at what the whole document leaves, not at the order of its lines", async () => {
    const { tenantId, line, document, move, buy, left } = await setUp();
    await db.update(company).set({ allowNegativeStock: false }).where(eq(company.tenantId, tenantId));
    await buy("1");
    await move(document("adjustment"), [line("adjustment", "-3"), line("adjustment", "5", { line: "2" })]);
    expect(await left()).toBe("3.0000");
    await expect(move(document(), [line("sale", "2"), line("sale", "2", { line: "2" })])).rejects.toMatchObject({
      message: 'No hay stock suficiente de "Clavo" en "Almacén principal": hay 3 y necesitas 4.',
    });
  });

  it("a register sale is recorded even if the product was deactivated since then", async () => {
    const { a, as, line, document, move } = await setUp();
    await as((w) => updateProduct(w, ["owner"], a, { active: false }));
    await expect(move(document(), [line("sale", "1")])).rejects.toMatchObject({ status: 409 });
    await move(document("sale_note"), [line("sale", "1")], { alreadyHappened: true });
  });
});

describe("a deactivated product", () => {
  it("is not sold or bought, but what is left of it can move", async () => {
    const { a, as, north, line, document, move, buy, left } = await setUp();
    await buy("9");
    await as((w) => updateProduct(w, ["owner"], a, { active: false }));
    const refused = { status: 409, message: 'El producto "Clavo" está desactivado.' };
    await expect(move(document(), [line("sale", "1")])).rejects.toMatchObject(refused);
    await expect(buy("1")).rejects.toMatchObject(refused);
    await move(document("credit_note"), [line("sale_return", "1")]);
    await move(document("transfer"), [
      line("transfer_out", "4"),
      line("transfer_in", "4", { warehouseId: north.warehouseId }),
    ]);
    await move(document("adjustment"), [line("adjustment", "-5")]);
    await move(document("stock_count"), [line("count", "-1")]);
    expect([await left(), await left(a, north.warehouseId)]).toEqual(["0.0000", "4.0000"]);
  });
});

describe("reverseStock", () => {
  it("gives the stock back to the original warehouse and keeps both movements", async () => {
    const { a, as, north, line, document, move, buy, left, history, verify } = await setUp();
    await buy("10", { unitCost: "2" });
    const sale = document();
    await move(sale, [
      line("sale", "3", { unitCost: "2" }),
      line("sale", "1", { line: "2", warehouseId: north.warehouseId }),
    ]);
    await as((w) => updateProduct(w, ["owner"], a, { active: false }));
    const { movements } = await as((w) => reverseStock(w, sale));
    expect(movements).toHaveLength(2);
    expect([await left(), await left(a, north.warehouseId)]).toEqual(["10.0000", "0.0000"]);
    const rows = await history();
    expect(rows).toHaveLength(5);
    const original = rows.find((row) => row.quantity === "-3.0000");
    expect(rows.find((row) => row.reversesId === original?.id)).toMatchObject({
      quantity: "3.0000",
      reason: "sale",
      unitCost: "2.0000000",
      sourceId: sale.id,
    });
    await verify();
  });

  it("only once, also when both requests arrive together", async () => {
    const { as, line, document, move, buy, left } = await setUp();
    await buy("10");
    const sale = document();
    await move(sale, [line("sale", "3")]);
    const undo = () => as((w) => reverseStock(w, sale));
    const results = await Promise.all([undo(), undo(), undo()]);
    expect(results.map(({ movements }) => movements.length).sort()).toEqual([0, 0, 1]);
    // Nor does the document move it again.
    await expect(move(sale, [line("sale", "3")])).rejects.toMatchObject({ status: 409 });
    expect(await left()).toBe("10.0000");
    expect(await as((w) => reverseStock(w, document()))).toEqual({ movements: [], shortages: [] });
  });

  it("some lines, and later the rest", async () => {
    const { b, as, line, document, move, left, verify } = await setUp();
    const sale = document();
    await move(sale, [line("sale", "3"), line("sale", "4", { line: "2", productId: b })]);
    await as((w) => reverseStock(w, sale, ["1"]));
    expect([await left(), await left(b)]).toEqual(["0.0000", "-4.0000"]);
    await expect(as((w) => reverseStock(w, sale, ["1"]))).rejects.toMatchObject({
      status: 409,
      message: "El stock de este documento ya se devolvió.",
    });
    expect((await as((w) => reverseStock(w, sale))).movements).toMatchObject([{ productId: b, balance: "0.0000" }]);
    expect(await as((w) => reverseStock(w, sale))).toEqual({ movements: [], shortages: [] });
    await verify();
  });

  it("says when a voided purchase was already sold", async () => {
    const { tenantId, as, line, document, move } = await setUp();
    await db.update(company).set({ allowNegativeStock: false }).where(eq(company.tenantId, tenantId));
    const purchase = document("purchase");
    await move(purchase, [line("purchase", "5")]);
    await move(document(), [line("sale", "4")]);
    expect((await as((w) => reverseStock(w, purchase))).shortages).toMatchObject([{ balance: "-4.0000" }]);
  });
});

describe("a warehouse or a branch closed since then", () => {
  const closings = ["warehouse", "branch"] as const;
  async function withClosing(what: (typeof closings)[number]) {
    const all = await setUp();
    const { as, main, north, tenantId } = all;
    const [extra] = await db.insert(warehouse).values({ tenantId, branchId: main.id, name: "Depósito" }).returning();
    if (!extra) throw new Error("no warehouse");
    const place = what === "warehouse" ? extra.id : north.warehouseId;
    const close = () =>
      as(async (w) => {
        if (what === "warehouse") await updateWarehouse(w, extra.id, { active: false });
        else await updateBranch(w, north.id, { active: false });
      });
    return { ...all, close, place, there: { warehouseId: place } };
  }

  it.each(closings)("%s: takes a late sale and a void, and nothing else", async (what) => {
    const { tenantId, main, a, as, close, place, there, line, document, move, buy, left, verify } =
      await withClosing(what);
    const sale = document();
    await buy("5", there);
    await move(sale, [line("sale", "5", there)]);
    await close();
    await expect(move(document(), [line("sale", "1", there)])).rejects.toMatchObject({ status: 409 });
    await move(document("sale_note"), [line("sale", "1", there)], { alreadyHappened: true });
    expect(await left(a, place)).toBe("-1.0000");
    await as((w) => reverseStock(w, sale));
    expect(await left(a, place)).toBe("4.0000");
    // To close its branch, someone has to open it and empty it.
    if (what === "warehouse") {
      await expect(as((w) => updateBranch(w, main.id, { active: false }))).rejects.toMatchObject({
        message: 'El almacén "Depósito" está desactivado y todavía tiene stock. Reactívalo y déjalo en cero primero.',
      });
    }
    // Nobody is told to ask for that stock.
    await db.update(company).set({ allowNegativeStock: false }).where(eq(company.tenantId, tenantId));
    await expect(move(document(), [line("sale", "1")])).rejects.toMatchObject({
      message: expect.not.stringContaining("traslado"),
    });
    // Still only for who may write there.
    const branches = new BranchAccess({ read: "all", write: [] });
    const late = [line("sale", "1", there)];
    await expect(
      as((w) => moveStock({ ...w, branches }, document("sale_note"), late, { alreadyHappened: true })),
    ).rejects.toMatchObject({ status: 403 });
    await verify();
  });

  it.each(closings)("%s: also when it closes at the same time", async (what) => {
    const { a, as, close, place, there, line, document, move, buy, left, verify } = await withClosing(what);
    const [voided, purchase] = [document(), document("purchase")];
    await buy("8", there);
    await move(voided, [line("sale", "2", there)]);
    await move(purchase, [line("purchase", "1", there)]);
    // Nothing left, so it may close.
    await move(document(), [line("sale", "7", there)]);
    const late = () => move(document("sale_note"), [line("sale", "1", there)], { alreadyHappened: true });
    const [closing, ...others] = await Promise.allSettled([
      close(),
      late(),
      late(),
      as((w) => reverseStock(w, voided)),
      as((w) => reverseStock(w, purchase)),
    ]);
    expect(others.map(({ status }) => status)).toEqual(Array(4).fill("fulfilled"));
    // Either it closed first, or it saw the stock and stayed open.
    if (closing?.status === "rejected") expect(closing.reason).toMatchObject({ status: 409 });
    expect(await left(a, place)).toBe("-1.0000");
    await verify();
  });
});

describe("what has stock or movements", () => {
  it("a warehouse with stock stays open", async () => {
    const { as, main, line, document, move, buy } = await setUp();
    const extra = await as(async (w) => {
      const [row] = await w.tx
        .insert(warehouse)
        .values({ tenantId: w.tenantId, branchId: main.id, name: "Depósito" })
        .returning();
      return row?.id ?? "";
    });
    const close = () => as((w) => updateWarehouse(w, extra, { active: false }));
    await buy("1", { warehouseId: extra });
    await expect(close()).rejects.toMatchObject({
      status: 409,
      message: 'El almacén "Depósito" todavía tiene stock. Trasládalo o ajústalo a cero antes de desactivarlo.',
    });
    await move(document(), [line("sale", "1", { warehouseId: extra })]);
    await close();
    await expect(buy("1", { warehouseId: extra })).rejects.toMatchObject({ status: 409 });
  });

  it("a product with movements is not deleted", async () => {
    const { as, a, buy } = await setUp();
    await buy("1");
    await expect(as((w) => deleteProduct(w, a))).rejects.toMatchObject({ status: 409 });
  });

  it("movements never change, and nothing else writes them or the balances", async () => {
    const { tenantId, buy } = await setUp();
    await buy("1");
    const mine = eq(stockMovement.tenantId, tenantId);
    await expect(db.update(stockMovement).set({ quantity: "2" }).where(mine)).rejects.toThrow();
    await expect(db.delete(stockMovement).where(mine)).rejects.toThrow();
    await expect(db.delete(stockBalance).where(eq(stockBalance.tenantId, tenantId))).rejects.toThrow();
    const folder = new URL("../src/", import.meta.url);
    const writers = (readdirSync(folder, { recursive: true }) as string[])
      .filter((file) => file.endsWith(".ts"))
      .filter((file) =>
        /(insert|update)\(\s*(schema\.)?stock(Movement|Balance)\b/.test(readFileSync(new URL(file, folder), "utf8")),
      );
    expect(writers).toEqual(["services/stock.ts"]);
  });

  it("the database refuses a movement with the wrong sign", async () => {
    const { buy, history } = await setUp();
    await buy("1");
    const [row] = await history();
    if (!row) throw new Error("no movement");
    const wrong = { ...row, id: randomUUID(), sequence: 2, sourceId: "x", quantity: "-1" };
    await expect(db.insert(stockMovement).values(wrong)).rejects.toMatchObject({
      cause: { constraint: "stock_movement_reason_check" },
    });
  });
});

describe("goods that were already counted", () => {
  it("does not change the balance for what moved before the count, nor for its void", async () => {
    const { as, a, main, line, document, move, buy, left, history, verify } = await setUp();
    await buy("10");
    const warehouseId = main.warehouseId;
    const { id } = await as((w) => startCount(w, { warehouseId, familyId: null, note: null }));
    await as((w) => saveCountLines(w, id, { lines: [{ productId: a, quantity: "8" }] }));
    await as((w) => applyCount(w, id));
    const occurredAt = new Date(Date.now() - 60_000);
    const sale = { ...document("sale_note"), occurredAt };
    const lines = [line("sale", "2"), line("sale", "1", { line: "2" })];
    expect((await move(sale, lines, { alreadyHappened: true })).shortages).toEqual([]);
    expect(await left()).toBe("8.0000");
    // Undone before the count too: the goods were back on the shelf.
    await as((w) => reverseStock(w, sale, ["1"]));
    expect(await left()).toBe("8.0000");
    // They come back now.
    await as((w) => reverseStock(w, { type: sale.type, id: sale.id }));
    expect(await left()).toBe("9.0000");
    expect((await history()).map(({ reason, quantity }) => [reason, Number(quantity)])).toEqual([
      ["purchase", 10],
      ["count", -2],
      ["sale", -2],
      ["count", 2],
      ["sale", -1],
      ["count", 1],
      ["sale", 2],
      ["count", -2],
      ["sale", 1],
    ]);
    await verify();
  });

  it("leaves the daily check in peace when it finds nothing of what never moved", async () => {
    const { as, b, main } = await setUp();
    const { id } = await as((w) => startCount(w, { warehouseId: main.warehouseId, familyId: null, note: null }));
    await as((w) => saveCountLines(w, id, { lines: [{ productId: b, quantity: "0" }] }));
    expect(await as((w) => applyCount(w, id))).toMatchObject({ counted: 1, different: 0 });
    await checkStock(db);
  });

  it("waits for a count that is being saved before receiving a transfer, and asks about it", async () => {
    const { as, main, north, a, buy, left } = await setUp();
    await buy("10");
    const { transfer } = await as((w) =>
      sendTransfer(w, {
        fromWarehouseId: main.warehouseId,
        toWarehouseId: north.warehouseId,
        lines: [{ productId: a, quantity: "10" }],
      }),
    );
    const { id } = await as((w) => startCount(w, { warehouseId: north.warehouseId, familyId: null, note: null }));
    const [saved, finish] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const saving = as(async (w) => {
      await saveCountLines(w, id, { lines: [{ productId: a, quantity: "10" }] });
      saved.resolve();
      await finish.promise;
    });
    await saved.promise;
    const lines = transfer.lines.map((line) => ({ id: line.id, receivedQuantity: "10" }));
    const receiving = as((w) => receiveTransfer(w, transfer.id, { lines })).catch((error: unknown) => error);
    await new Promise((resolve) => setTimeout(resolve, 300));
    finish.resolve();
    await saving;
    expect(await receiving).toMatchObject({ status: 409, details: { countedProducts: [{ id: a }] } });
    expect(Number((await left(a, north.warehouseId)) ?? 0)).toBe(0);
  });

  it("asks about a day without its hour, and dates each product with the answer", async () => {
    const { as, a, b, main } = await setUp();
    const { warehouseId } = main;
    const { id } = await as((w) => startCount(w, { warehouseId, familyId: null, note: null }));
    await as((w) => saveCountLines(w, id, { lines: [{ productId: a, quantity: "5" }] }));
    // Counted yesterday.
    const day = 24 * 60 * 60_000;
    const [since, countedAt, until] = [36, 30, 12].map((hours) => new Date(Date.now() - hours * 60 * 60_000));
    if (!since || !countedAt || !until) throw new Error("no dates");
    await db.update(stockCountLine).set({ countedAt }).where(eq(stockCountLine.countId, id));
    const range = { warehouseId, productIds: [a, b], since, until };
    const ask = (countedProductIds?: string[]) => as((w) => movedBetween(w, range, { countedProductIds }, since));
    await expect(ask()).rejects.toThrow("Indica si ese conteo ya incluía este movimiento.");
    const [included, not] = [await ask([a]), await ask([])];
    expect([included(a), included(b)]).toEqual([since, since]);
    expect([not(a), not(b)]).toEqual([until, since]);
    // Nobody counted it then.
    const before = { ...range, since: new Date(since.getTime() - day), until: since };
    expect((await as((w) => movedBetween(w, before, {})))(a)).toEqual(since);
  });
});
