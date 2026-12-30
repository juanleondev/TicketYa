import { schema } from "@ticketya/erp-db";
import { toLimaDateString } from "@ticketya/shared";
import { and, asc, count, eq, getTableColumns, isNotNull, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeProvider } from "../src/einvoicing/fake";
import { systemBranches } from "../src/lib/branch-access";
import type { Write } from "../src/lib/write";
import type { IssueCreditNoteRequest, IssueSalesDocumentRequest } from "../src/schemas/sales-documents";
import type { CloseDocumentRequest } from "../src/schemas/sunat-sending";
import { createBranch, updateBranch } from "../src/services/branches";
import { closeDocument } from "../src/services/close-document";
import { recordCollection, voidCollection } from "../src/services/collections";
import { applyCreditNote, issueCreditNote, undoSale } from "../src/services/credit-notes";
import { addDelivery } from "../src/services/document-deliveries";
import { addInitialIgvRate } from "../src/services/igv-rates";
import { createParty, deleteParty } from "../src/services/parties";
import { units } from "../src/services/product-catalogs";
import { createProduct, deleteProduct, updateProduct } from "../src/services/products";
import { getStatement, listAging } from "../src/services/receivable-reports";
import {
  defaultWarehouse,
  getSalesDocument,
  type IssueOptions,
  issueSalesDocument,
  readSalesDocument,
  toIssueRequest,
} from "../src/services/sales-documents";
import { applyCount, saveCountLines, startCount } from "../src/services/stock-counts";
import { createTenant, useDb, writeAs } from "./helpers";

const {
  auditLog,
  collection,
  documentSeries,
  party,
  receivable,
  receivableInstalment,
  receivablePayment,
  salesDocument,
  salesDocumentLine,
  stockBalance,
  stockMovement,
} = schema;
const db = useDb();

async function setUp() {
  const { tenantId } = await createTenant(db);
  const as = <T>(run: (w: Write) => Promise<T>) => writeAs(db, tenantId, run);
  await as(addInitialIgvRate);
  const main = (await as((w) => createBranch(w, { name: "Centro", establishmentCode: "0000" }))).id;
  const north = (await as((w) => createBranch(w, { name: "Norte", establishmentCode: "0001" }))).id;
  const unit = await as((w) => units.create(w, { name: "Unidad", sunatCode: "NIU" }));
  const add = async (name: string, more = {}) =>
    (await as((w) => createProduct(w, ["owner"], { name, unitId: unit.id, ...more }))).id;
  const [nail, seed] = [await add("Clavo"), await add("Semilla", { igvType: "exempt" })];
  const customer = await as((w) =>
    createParty(w, ["owner"], {
      docType: "ruc",
      docNumber: "20999999027",
      name: "Cliente S.A.",
      isCustomer: true,
      paymentTermDays: 30,
      creditLimit: "1000",
    }),
  );
  const input = (more: Partial<IssueSalesDocumentRequest> = {}): IssueSalesDocumentRequest => ({
    branchId: main,
    type: "boleta",
    customerId: null,
    currency: "PEN",
    lines: [{ productId: nail, quantity: "2", unitPrice: "1.5" }],
    payment: { condition: "cash", payments: [{ method: "cash" }] },
    ...more,
  });
  const issue = (more: Partial<IssueSalesDocumentRequest> = {}, options?: IssueOptions) =>
    as((w) => issueSalesDocument(w, input(more), options));
  const saved = (id: string) => readSalesDocument(db, tenantId, systemBranches(), id);
  const numbers = async (branchId: string) =>
    (
      await db
        .select({ number: salesDocument.number })
        .from(salesDocument)
        .where(and(eq(salesDocument.tenantId, tenantId), eq(salesDocument.branchId, branchId)))
        .orderBy(asc(salesDocument.number))
    ).map((row) => row.number);
  return { tenantId, as, main, north, nail, seed, customer, issue, saved, numbers };
}
const inDays = (days: number) => toLimaDateString(Date.now() + days * 86_400_000);
const upTo = (n: number) => Array.from({ length: n }, (_, index) => index + 1);

describe("numbering", () => {
  it("50 documents at once get 50 consecutive numbers, and the stock of all of them", async () => {
    const { main, nail, issue, numbers } = await setUp();
    await Promise.all(upTo(50).map(() => issue()));
    expect(await numbers(main)).toEqual(upTo(50));
    const [balance] = await db.select().from(stockBalance).where(eq(stockBalance.productId, nail));
    expect(balance?.quantity).toBe("-100.0000");
  });

  it("two branches at once keep their own numbers", async () => {
    const { main, north, issue, numbers } = await setUp();
    await Promise.all(upTo(24).map((n) => issue({ branchId: n % 2 ? main : north })));
    expect([await numbers(main), await numbers(north)]).toEqual([upTo(12), upTo(12)]);
  });

  it("one that fails uses no number and leaves nothing", async () => {
    const { tenantId, main, as, issue, numbers } = await setUp();
    const failing = as(async (w) => {
      await issueSalesDocument(w, {
        branchId: main,
        type: "boleta",
        customerId: null,
        currency: "PEN",
        lines: [{ description: "Algo", quantity: "1", unitPrice: "1" }],
        payment: { condition: "cash", payments: [{ method: "cash" }] },
      });
      throw new Error("late failure");
    });
    await expect(failing).rejects.toThrow("late failure");
    expect((await issue()).document.number).toBe(1);
    expect(await numbers(main)).toEqual([1]);
    expect(await db.$count(salesDocumentLine, eq(salesDocumentLine.tenantId, tenantId))).toBe(1);
  });

  it("without an active series it moves no stock", async () => {
    const { tenantId, main, issue } = await setUp();
    await db
      .update(documentSeries)
      .set({ active: false })
      .where(and(eq(documentSeries.branchId, main), eq(documentSeries.type, "boleta")));
    await expect(issue()).rejects.toMatchObject({
      status: 409,
      message: 'La sucursal "Centro" no tiene una serie activa de boletas.',
    });
    expect(await db.$count(stockMovement, eq(stockMovement.tenantId, tenantId))).toBe(0);
  });
});

it("says when the rate of today is 0 %", async () => {
  const { tenantId, issue } = await setUp();
  await db.update(schema.igvRate).set({ percentage: "0" }).where(eq(schema.igvRate.tenantId, tenantId));
  await expect(issue()).rejects.toMatchObject({ status: 409, message: expect.stringContaining("es 0 %") });
});

describe("what is saved", () => {
  it("can always be sent to SUNAT, with the amounts of the document", async () => {
    const { customer, nail, seed, issue, saved } = await setUp();
    const sunat = new FakeProvider();
    const free = (description: string, quantity: string, unitPrice: string) => ({ description, quantity, unitPrice });
    const cases: Partial<IssueSalesDocumentRequest>[] = [
      {},
      { type: "factura", customerId: customer.id },
      { type: "factura", customerId: customer.id, payment: { condition: "credit" } },
      {
        type: "factura",
        customerId: customer.id,
        payment: {
          condition: "credit",
          instalments: [
            { amount: "1", dueDate: inDays(7) },
            { amount: "2.00", dueDate: inDays(30) },
          ],
        },
      },
      { customerId: customer.id, payment: { condition: "credit", days: 7 } },
      { customerId: customer.id, lines: [free("Servicio de corte", "1", "900")] },
      { lines: [{ productId: seed, quantity: "3.5", unitPrice: "2.3333333" }] },
      {
        lines: [
          { productId: nail, quantity: "1", unitPrice: "0.03" },
          { productId: seed, quantity: "1", unitPrice: "0.01" },
        ],
      },
      { lines: Array(500).fill(free("Perno", "1", "1")) },
      { lines: Array(300).fill(free("Tuerca", "3", "0.33")) },
      { customerId: customer.id, lines: [free("Arena", "9999999.9999", "0.0333333"), free("Cal", "0.0001", "999999")] },
      { lines: [{ ...free("Alambre\u0001 <n.° 8> & más", "2.25", "4.1234567"), unit: "KGM" }] },
    ];
    for (const more of cases) {
      const { document } = await issue(more);
      const rows = await saved(document.id);
      const request = toIssueRequest(rows);
      expect((await sunat.prepare(request)).fileName).toContain(`${document.series}-${document.number}`);
      expect(request.totals.total).toBe(document.total);
      expect((await sunat.issue(await sunat.prepare(request))).kind).toBe("accepted");
    }
  });

  it("says the day and the hour of Lima", async () => {
    const { issue, saved } = await setUp();
    const rows = await saved((await issue()).document.id);
    const issuedAt = new Date("2027-01-01T04:59:58.000Z");
    const request = toIssueRequest({ ...rows, document: { ...rows.document, issuedAt, issueDate: "2026-12-31" } });
    expect(request).toMatchObject({ issueDate: "2026-12-31", issueTime: "23:59:58" });
  });

  it("does not follow later changes of the product", async () => {
    const { as, nail, issue, saved } = await setUp();
    const { document } = await issue();
    await as((w) => updateProduct(w, ["owner"], nail, { name: "Otro", igvType: "exempt" }));
    expect((await saved(document.id)).lines[0]).toMatchObject({ description: "Clavo", igvType: "taxed" });
    await expect(as((w) => deleteProduct(w, nail))).rejects.toMatchObject({ status: 409 });
  });

  it("no column can be edited, only those of its sending; and nothing can be deleted", async () => {
    const { tenantId, issue, saved } = await setUp();
    const { id } = (await issue()).document;
    const before = await saved(id);
    const where = sql`where id = ${id}`;
    const values: Record<string, string> = { uuid: "gen_random_uuid()", boolean: "false", date: "'2020-01-01'" };
    const ofTheSending = ["status", "send_next_at", "send_tries", "updated_at"];
    const columns = Object.values(getTableColumns(salesDocument)).filter(({ name }) => !ofTheSending.includes(name));
    for (const { name } of columns) {
      const { rows } = await db.execute<{ type: string }>(
        sql`select data_type as type from information_schema.columns where table_name = 'sales_document' and column_name = ${name}`,
      );
      const type = rows[0]?.type ?? "";
      const value = values[type] ?? (type === "text" ? "'x'" : type.startsWith("timestamp") ? "'2020-01-01'" : "77");
      const edit = db.execute(sql`update sales_document set ${sql.raw(`"${name}" = ${value}`)} ${where}`);
      await expect(edit, name).rejects.toMatchObject({
        cause: { message: expect.stringContaining("cannot be edited") },
      });
    }
    await expect(db.execute(sql`delete from sales_document ${where}`)).rejects.toThrow();
    const mine = eq(salesDocumentLine.tenantId, tenantId);
    await expect(db.update(salesDocumentLine).set({ description: "x" }).where(mine)).rejects.toThrow();
    await expect(db.delete(salesDocumentLine).where(mine)).rejects.toThrow();
    expect(await saved(id)).toEqual(before);
    await db.update(salesDocument).set({ status: "accepted" }).where(eq(salesDocument.id, id));
    expect((await saved(id)).document.status).toBe("accepted");
  });
});

describe("where the sale came from", () => {
  it("goods that already left do not move stock again, even if the product was deactivated since", async () => {
    const { tenantId, as, nail, issue, saved } = await setUp();
    await as((w) => updateProduct(w, ["owner"], nail, { active: false }));
    await expect(issue()).rejects.toMatchObject({ status: 409 });
    const { document, shortages } = await issue({}, { movesStock: false });
    expect(shortages).toEqual([]);
    expect((await saved(document.id)).document.movesStock).toBe(false);
    expect(await db.$count(stockMovement, eq(stockMovement.tenantId, tenantId))).toBe(0);
  });

  it("nothing stops a sale that a register already made", async () => {
    const { tenantId, as, main, nail, customer, issue } = await setUp();
    await db.update(schema.company).set({ allowNegativeStock: false }).where(eq(schema.company.tenantId, tenantId));
    await expect(issue()).rejects.toMatchObject({ status: 409 });
    await as((w) => updateProduct(w, ["owner"], nail, { active: false }));
    await as((w) => deleteParty(w, customer.id));
    await as((w) => updateBranch(w, main, { active: false }));
    const { document, shortages } = await issue(
      { type: "factura", customerId: customer.id },
      { soldAt: new Date("2026-01-02T15:00:00.000Z") },
    );
    expect(document).toMatchObject({ series: "F001", number: 1, customer: { id: customer.id } });
    expect(shortages).toMatchObject([{ productId: nail, balance: "-2.0000" }]);
  });

  it("an earlier sale keeps its date, and the document has the one of today", async () => {
    const { tenantId, issue } = await setUp();
    const soldAt = new Date("2026-01-02T15:00:00.000Z");
    const { document } = await issue({}, { soldAt });
    expect(document.soldAt).toBe(soldAt.toISOString());
    expect(Math.abs(Date.parse(document.issuedAt) - Date.now())).toBeLessThan(60_000);
    const [movement] = await db.select().from(stockMovement).where(eq(stockMovement.tenantId, tenantId));
    expect(movement).toMatchObject({ occurredAt: soldAt, sourceType: "sales_document", sourceId: document.id });
  });
});

it("a branch with documents that SUNAT did not accept stays open", async () => {
  const { tenantId, as, north, issue } = await setUp();
  const line = { description: "Servicio", quantity: "1", unitPrice: "5" };
  const { document } = await issue({ branchId: north, lines: [line] });
  const close = () => as((w) => updateBranch(w, north, { active: false }));
  await expect(close()).rejects.toMatchObject({
    status: 409,
    message: "Esta sucursal tiene comprobantes que SUNAT todavía no aceptó. Resuélvelos antes de desactivarla.",
  });
  await db.update(salesDocument).set({ status: "accepted" }).where(eq(salesDocument.id, document.id));
  await close();
  const audits = and(eq(auditLog.tenantId, tenantId), eq(auditLog.action, "sales_document.created"));
  expect(await db.$count(auditLog, audits)).toBe(1);
});

describe("collections", () => {
  it("what was paid is always the sum of the payments, which cannot be edited or undone twice", async () => {
    const { tenantId, as, customer, issue } = await setUp();
    const sell = async () => (await issue({ customerId: customer.id, payment: { condition: "credit" } })).document.id;
    const ids = [await sell(), await sell()];
    const collect = (amount: string) =>
      as((w) =>
        recordCollection(w, {
          customerId: customer.id,
          method: "cash",
          documents: ids.map((documentId) => ({ documentId, amount })),
        }),
      );
    await collect("0.1");
    const { collection: wrong } = await collect("1.7");
    // Voiding and receiving at once.
    await Promise.all([as((w) => voidCollection(w, wrong.id, { reason: "Error" })), collect("0.2"), collect("0.3")]);
    const debts = await db
      .select({ paid: receivable.paid, sum: sql<string>`sum(${receivablePayment.amount})`, rows: count() })
      .from(receivable)
      .innerJoin(receivablePayment, eq(receivablePayment.receivableId, receivable.id))
      .where(eq(receivable.tenantId, tenantId))
      .groupBy(receivable.id);
    expect(debts).toEqual(Array(2).fill({ paid: "0.60", sum: "0.60", rows: 5 }));

    const [undone] = await db
      .select()
      .from(receivablePayment)
      .where(and(eq(receivablePayment.tenantId, tenantId), isNotNull(receivablePayment.reversesId)));
    const { id: _id, ...again } = undone as NonNullable<typeof undone>;
    await expect(db.insert(receivablePayment).values(again)).rejects.toThrow();
    await expect(db.insert(receivablePayment).values({ ...again, reversesId: null })).rejects.toThrow();
    await expect(db.delete(collection).where(eq(collection.id, wrong.id))).rejects.toThrow();
  });
});

describe("reports of debts", () => {
  afterEach(() => vi.useRealTimers());
  /** Noon in Lima of a day, for everything until the next one. */
  const travel = (day: string) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(`${day}T17:00:00.000Z`);
  };

  it("overdue debts by age, taking what was paid from the first instalments", async () => {
    const { tenantId, customer, issue } = await setUp();
    const owe = (total: string, instalments?: { amount: string; dueDate: string }[]) =>
      issue({
        customerId: customer.id,
        lines: [{ description: "Servicio", quantity: "1", unitPrice: total }],
        payment: { condition: "credit", ...(instalments ? { instalments } : { days: 10 }) },
      });
    const aging = (status: "all" | "overdue" = "all") =>
      listAging(db, tenantId, systemBranches(), { status, page: 1, pageSize: 50 });
    travel("2026-01-01");
    const { document } = await owe("60", [
      { amount: "10", dueDate: "2026-01-05" },
      { amount: "20", dueDate: "2026-01-15" },
      { amount: "30", dueDate: "2026-01-31" },
    ]);
    await db.update(receivable).set({ paid: "15" }).where(eq(receivable.documentId, document.id));
    const zero = { notDue: "0.00", days1to30: "0.00", days31to60: "0.00", days61to90: "0.00", over90: "0.00" };
    const on = async (day: string) => {
      travel(day);
      const { debtors, totals } = await aging();
      expect(totals.map(({ currency: _, ...row }) => row)).toEqual(
        debtors.map(({ currency: _c, customer: _p, oldestDueDate: _o, ...row }) => row),
      );
      return debtors[0];
    };
    // On its day it is not overdue yet.
    expect(await on("2026-01-15")).toMatchObject({ ...zero, notDue: "45.00", overdue: "0.00" });
    expect((await aging("overdue")).total).toBe(0);
    const oldest = { oldestDueDate: "2026-01-15", total: "45.00" };
    expect(await on("2026-01-16")).toMatchObject({ ...zero, ...oldest, days1to30: "15.00", notDue: "30.00" });
    expect((await aging("overdue")).total).toBe(1);
    expect(await on("2026-02-14")).toMatchObject({ ...zero, ...oldest, days1to30: "45.00", overdue: "45.00" });
    expect(await on("2026-02-15")).toMatchObject({ ...zero, ...oldest, days1to30: "30.00", days31to60: "15.00" });
    expect(await on("2026-03-16")).toMatchObject({ ...zero, ...oldest, days31to60: "45.00" });
    expect(await on("2026-03-17")).toMatchObject({ ...zero, ...oldest, days31to60: "30.00", days61to90: "15.00" });
    expect(await on("2026-04-16")).toMatchObject({ ...zero, ...oldest, days61to90: "30.00", over90: "15.00" });
    expect(await on("2026-05-30")).toMatchObject({ ...zero, ...oldest, over90: "45.00", overdue: "45.00" });
  });

  it("a statement is always the total less the payments, whatever was voided, and never below zero", async () => {
    const { tenantId, as, customer, issue } = await setUp();
    await db.update(party).set({ creditLimit: "100000" }).where(eq(party.id, customer.id));
    const statement = async (from: string, to: string) =>
      (await getStatement(db, tenantId, systemBranches(), { customerId: customer.id, from, to })).accounts[0];
    const owed = async () => {
      const { totals } = await listAging(db, tenantId, systemBranches(), { status: "all", page: 1, pageSize: 50 });
      return totals[0]?.total ?? "0.00";
    };
    const active: string[] = [];
    for (let n = 1; n <= 20; n++) {
      const day = `2026-03-${String(n).padStart(2, "0")}`;
      travel(day);
      const { document } = await issue({
        customerId: customer.id,
        lines: [{ description: "Servicio", quantity: "1", unitPrice: `${n * 7}.${10 + n}` }],
        payment: { condition: "credit" },
      });
      const collect = (method: "cash" | "transfer") =>
        as((w) =>
          recordCollection(w, {
            ...{ customerId: customer.id, method, receivedDate: day },
            documents: [{ documentId: document.id, amount: document.total }],
          }),
        );
      const { collection: paid } = await collect("cash");
      const undo = (id: string) => as((w) => voidCollection(w, id, { reason: "Error" }));
      // Typed again later, with the day the money came in.
      if (n % 4 === 0) {
        travel(`2026-03-${n + 1}`.replace(/-(\d)$/, "-0$1"));
        await undo(paid.id);
        await collect("transfer");
      } else active.push(paid.id);
      if (n % 3 === 0) await undo(active.splice(n % active.length, 1)[0] as string);
      const closing = (await statement("2026-03-01", "2026-03-31"))?.closing;
      expect(closing ?? "0.00").toBe(await owed());
    }
    const whole = await statement("2026-03-01", "2026-03-31");
    expect(whole?.entries.every(({ balance }) => !balance.startsWith("-"))).toBe(true);
    for (let n = 2; n <= 20; n++) {
      const day = `2026-03-${String(n).padStart(2, "0")}`;
      const rest = await statement(day, "2026-03-31");
      const before = whole?.entries.filter(({ date }) => date < day).at(-1);
      expect(rest).toMatchObject({ opening: before?.balance, closing: whole?.closing });
    }
  });

  it("a sale that was paid before its document was issued is never below zero", async () => {
    const { tenantId, as, customer, issue } = await setUp();
    travel("2026-03-10");
    const { document } = await issue(
      { customerId: customer.id, payment: { condition: "credit" } },
      { soldAt: new Date("2026-03-05T15:00:00.000Z") },
    );
    const documents = [{ documentId: document.id, amount: "3" }];
    await as((w) =>
      recordCollection(w, { customerId: customer.id, method: "cash", receivedDate: "2026-03-06", documents }),
    );
    const query = { customerId: customer.id, from: "2026-03-01", to: "2026-03-08" };
    const { accounts } = await getStatement(db, tenantId, systemBranches(), query);
    expect(accounts[0]?.entries.map(({ date, balance }) => [date, balance])).toEqual([
      ["2026-03-05", "3.00"],
      ["2026-03-06", "0.00"],
    ]);
  });
});

describe("credit", () => {
  const onCredit = { payment: { condition: "credit" as const } };
  const owed = (total: string) => [{ description: "Servicio", quantity: "1", unitPrice: total }];

  it("sales at once in two branches never pass the limit together", async () => {
    const { main, north, customer, issue } = await setUp();
    const sell = (branchId: string) => issue({ branchId, customerId: customer.id, lines: owed("300"), ...onCredit });
    const results = await Promise.allSettled(upTo(8).map((n) => sell(n % 2 ? main : north)));
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(3);
    const mine = eq(receivable.customerId, customer.id);
    expect((await db.select().from(receivable).where(mine)).map(({ amount }) => amount)).toEqual(
      Array(3).fill("300.00"),
    );
    // What is paid makes room for more.
    await db.update(receivable).set({ paid: "200" }).where(mine);
    await issue({ customerId: customer.id, lines: owed("700"), ...onCredit });
    await expect(issue({ customerId: customer.id, lines: owed("0.10"), ...onCredit })).rejects.toMatchObject({
      status: 409,
      message: 'Con esta venta "Cliente S.A." debería S/ 1000.10 y su límite de crédito es S/ 1000.00.',
    });
  });

  it("a sale already made passes the limit and the days", async () => {
    const { tenantId, customer, issue } = await setUp();
    const soldAt = new Date("2026-01-02T15:00:00.000Z");
    const { document } = await issue(
      { customerId: customer.id, lines: owed("5000"), payment: { condition: "credit", days: 60 } },
      { soldAt },
    );
    expect(document.payment).toMatchObject({ balance: "5000.00", dueDate: inDays(60) });

    // Not even without credit any more, or with what is already due.
    await db.update(party).set({ paymentTermDays: 0, creditLimit: "0" }).where(eq(party.tenantId, tenantId));
    const factura = { type: "factura" as const, customerId: customer.id, lines: owed("30") };
    const now = (await issue({ ...factura, ...onCredit }, { soldAt })).document.payment;
    expect(now?.instalments).toEqual([{ amount: "30.00", dueDate: inDays(1) }]);
    const instalments = [
      { amount: "10", dueDate: "2026-01-09" },
      { amount: "20", dueDate: inDays(5) },
    ];
    const old = await issue({ ...factura, payment: { condition: "credit", instalments } }, { soldAt });
    expect(old.document.payment?.instalments.map(({ dueDate }) => dueDate)).toEqual([inDays(1), inDays(5)]);
  });

  it("a debt cannot be deleted, nor its instalments or payments edited", async () => {
    const { tenantId, customer, issue } = await setUp();
    await issue({ customerId: customer.id, ...onCredit });
    await issue();
    for (const table of [receivable, receivableInstalment, receivablePayment]) {
      await expect(db.delete(table).where(eq(table.tenantId, tenantId))).rejects.toThrow();
      if (table !== receivable) {
        await expect(db.update(table).set({ amount: "1" }).where(eq(table.tenantId, tenantId))).rejects.toThrow();
      }
    }
  });
});

describe("credit notes", () => {
  const all = { reasonCode: "06", reason: "Devolvió todo", returnsGoods: true } as const;
  const some = { reasonCode: "07", reason: "Devolvió una parte", returnsGoods: true } as const;
  const less = { reasonCode: "09", reason: "Precio mal puesto", returnsGoods: false } as const;

  async function withNotes() {
    const setup = await setUp();
    const status = (id: string, to: (typeof schema.SALES_DOCUMENT_STATUSES)[number]) =>
      db.update(salesDocument).set({ status: to }).where(eq(salesDocument.id, id));
    const accepted = async (more: Partial<IssueSalesDocumentRequest> = {}) => {
      const { document } = await setup.issue({ type: "factura", customerId: setup.customer.id, ...more });
      await status(document.id, "accepted");
      return document;
    };
    const credit = async (id: string, input: IssueCreditNoteRequest) =>
      (await setup.as((w) => issueCreditNote(w, id, input))).document;
    /** What the sending does when SUNAT accepts a note. */
    const accept = (id: string) =>
      setup.as(async (w) => {
        const [note] = await w.tx.select().from(salesDocument).where(eq(salesDocument.id, id)).for("update");
        if (!note) throw new Error("no note");
        await w.tx.update(salesDocument).set({ status: "accepted" }).where(eq(salesDocument.id, id));
        await applyCreditNote(w, note);
      });
    const stockOf = async (productId: string) => {
      const rows = await db.select().from(stockBalance).where(eq(stockBalance.productId, productId));
      return rows.map(({ quantity }) => quantity);
    };
    const paymentOf = async (id: string) => (await getSalesDocument(db, setup.tenantId, systemBranches(), id)).payment;
    return { ...setup, status, accepted, credit, accept, stockOf, paymentOf };
  }

  it("can always be sent to SUNAT, and all of them add up to the document", async () => {
    const { nail, seed, saved, accepted, credit } = await withNotes();
    const sunat = new FakeProvider();
    const lines = [
      { productId: nail, quantity: "3", unitPrice: "3.3333333" },
      { productId: seed, quantity: "7", unitPrice: "1.43" },
      { description: "Corte", quantity: "1", unitPrice: "0.05" },
    ];
    const check = async (id: string) => {
      const rows = await saved(id);
      const prepared = await sunat.prepare(toIssueRequest(rows));
      expect((await sunat.issue(prepared)).kind).toBe("accepted");
      return rows;
    };
    for (const type of ["factura", "boleta"] as const) {
      const whole = await accepted({ type, lines });
      const note = await credit(whole.id, all);
      const { taxed, exempt, igv, total } = whole;
      expect(note).toMatchObject({ taxed, exempt, igv, total, series: type === "factura" ? "FC01" : "BC01" });
      await check(note.id);
    }

    const document = await accepted({ lines });
    const parts = [
      await credit(document.id, { ...less, lines: [{ position: 1, amount: "1.01" }] }),
      await credit(document.id, { ...some, lines: [{ position: 1, quantity: "1" }] }),
      await credit(document.id, {
        ...some,
        lines: [
          { position: 2, quantity: "0.5" },
          { position: 1, quantity: "2" },
        ],
      }),
      await credit(document.id, {
        ...some,
        lines: [
          { position: 2, quantity: "6.5" },
          { position: 3, quantity: "1" },
        ],
      }),
    ];
    for (const { id } of parts) await check(id);
    const cents = parts.reduce((total, part) => total + Math.round(Number(part.total) * 100), 0);
    expect(cents).toBe(Math.round(Number(document.total) * 100));
    await expect(credit(document.id, { ...less, lines: [{ position: 1, amount: "0.01" }] })).rejects.toMatchObject({
      status: 409,
      message: "De la línea 1 quedan 0.00 por acreditar.",
    });
  });

  it("several at once never credit more than the document has", async () => {
    const { accepted, credit, tenantId } = await withNotes();
    const { id } = await accepted({ lines: [{ description: "Arena", quantity: "5", unitPrice: "10" }] });
    const results = await Promise.allSettled(
      upTo(8).map(() => credit(id, { ...some, lines: [{ position: 1, quantity: "2" }] })),
    );
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(2);
    expect(results.find(({ status }) => status === "rejected")).toMatchObject({
      reason: { status: 409, message: "De la línea 1 quedan 1 por devolver." },
    });
    const other = await accepted();
    const whole = await Promise.allSettled(upTo(4).map(() => credit(other.id, all)));
    expect(whole.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    const notes = and(eq(salesDocument.tenantId, tenantId), eq(salesDocument.type, "factura_credit_note"));
    expect(await db.$count(salesDocument, notes)).toBe(3);
  });

  it("never credits more base or IGV than each line has", async () => {
    const { accepted, credit } = await withNotes();
    for (const [quantity, unitPrice, part, notes] of [
      ["3", "10", "1", 3],
      ["100", "0.1", "10", 10],
      ["7", "0.99", "1", 7],
    ] as const) {
      const document = await accepted({ lines: [{ description: "Arena", quantity, unitPrice }] });
      let [taxed, igv] = [0, 0];
      for (const _ of upTo(notes)) {
        const note = await credit(document.id, { ...some, lines: [{ position: 1, quantity: part }] });
        taxed += Math.round(Number(note.taxed) * 100);
        igv += Math.round(Number(note.igv) * 100);
      }
      expect([taxed, igv]).toEqual([Number(document.taxed), Number(document.igv)].map((sun) => Math.round(sun * 100)));
    }
  });

  it("goods of a closed branch can come back, and not what was already credited in full", async () => {
    const { as, accepted, credit, north } = await withNotes();
    const lines = [{ description: "Arena", quantity: "2", unitPrice: "1.5" }];
    const { id } = await accepted({ branchId: north, lines });
    await as((w) => updateBranch(w, north, { active: false }));
    await credit(id, { ...less, lines: [{ position: 1, amount: "3" }] });
    await expect(credit(id, { ...some, lines: [{ position: 1, quantity: "1" }] })).rejects.toMatchObject({
      status: 409,
      message: "La línea 1 ya se acreditó por completo. Si los productos volvieron, ajusta su stock.",
    });
  });

  it("one that SUNAT rejected credits nothing", async () => {
    const { accepted, credit, status } = await withNotes();
    const { id } = await accepted();
    await status((await credit(id, all)).id, "rejected");
    const second = await credit(id, all);
    expect(second.number).toBe(2);
    await expect(credit(id, all)).rejects.toMatchObject({ status: 409 });
  });

  it("only credits what SUNAT accepted, and never another credit note", async () => {
    const { issue, accepted, credit, status } = await withNotes();
    const pending = (await issue()).document;
    const refused = {
      status: 409,
      message: "Solo puedes emitir una nota de crédito de un comprobante que SUNAT aceptó.",
    };
    await expect(credit(pending.id, all)).rejects.toMatchObject(refused);
    await status(pending.id, "rejected");
    await expect(credit(pending.id, all)).rejects.toMatchObject(refused);
    const note = await credit((await accepted()).id, all);
    await status(note.id, "accepted");
    await expect(credit(note.id, all)).rejects.toMatchObject({
      status: 409,
      message: "Una nota de crédito no se puede acreditar.",
    });
  });

  it("moves no stock and changes no debt until SUNAT accepts it", async () => {
    const { tenantId, accepted, credit, saved } = await withNotes();
    const document = await accepted({ payment: { condition: "credit" } });
    const before = await saved(document.id);
    const moved = () => db.$count(stockMovement, eq(stockMovement.tenantId, tenantId));
    expect(await moved()).toBe(1);
    const note = await credit(document.id, all);
    expect(await moved()).toBe(1);
    expect(await saved(document.id)).toEqual(before);
    expect(note.payment).toBeNull();
    expect(await db.$count(receivable, eq(receivable.tenantId, tenantId))).toBe(1);
  });

  it("copies the customer, the currency and the rates of the document", async () => {
    const { tenantId, as, customer, accepted, credit } = await withNotes();
    const document = await accepted();
    await db.update(party).set({ name: "Otro nombre" }).where(eq(party.id, customer.id));
    await db.update(schema.igvRate).set({ percentage: "10" }).where(eq(schema.igvRate.tenantId, tenantId));
    await as((w) => updateBranch(w, document.branchId, { address: "Calle Nueva 1" }));
    expect(await credit(document.id, all)).toMatchObject({
      customer: document.customer,
      igvPercentage: "18.00",
      igv: document.igv,
      issuer: { address: "Calle Nueva 1" },
    });
  });

  it("once accepted, returns the goods and takes the debt off, only once", async () => {
    const { nail, customer, issue, accepted, credit, accept, stockOf, paymentOf, tenantId } = await withNotes();
    await db.update(schema.product).set({ lastCostPen: "4" }).where(eq(schema.product.id, nail));
    const lines = [
      { description: "Corte", quantity: "1", unitPrice: "100" },
      { productId: nail, quantity: "3", unitPrice: "300" },
    ];
    const document = await accepted({ lines, payment: { condition: "credit" } });
    await db.update(schema.product).set({ lastCostPen: "9" }).where(eq(schema.product.id, nail));
    const more = { customerId: customer.id, lines: [{ description: "x", quantity: "1", unitPrice: "300" }] };
    const onCredit = { ...more, payment: { condition: "credit" as const } };
    await expect(issue(onCredit)).rejects.toMatchObject({ status: 409 });

    const { id } = await credit(document.id, { ...some, lines: [{ position: 2, quantity: "1" }] });
    // Also when two workers finish at the same time.
    await Promise.all([accept(id), accept(id)]);
    await accept(id);
    expect(await stockOf(nail)).toEqual(["-2.0000"]);
    expect(await paymentOf(document.id)).toMatchObject({
      paid: "0.00",
      credited: "300.00",
      balance: "700.00",
      toReturn: "0.00",
      instalments: [{ amount: "1000.00" }],
    });
    const back = and(eq(stockMovement.tenantId, tenantId), eq(stockMovement.sourceType, "credit_note"));
    expect(await db.select().from(stockMovement).where(back)).toMatchObject([
      { quantity: "1.0000", reason: "sale_return", unitCost: "4.0000000", sourceId: id },
    ]);
    // There is room in the limit again.
    await issue(onCredit);
  });

  it("what was already paid is money to give back", async () => {
    const { as, nail, customer, accepted, credit, accept, stockOf, paymentOf } = await withNotes();
    const cash = await accepted();
    await accept((await credit(cash.id, { ...less, lines: [{ position: 1, amount: "1" }] })).id);
    expect(await stockOf(nail)).toEqual(["-2.0000"]);
    expect(await paymentOf(cash.id)).toMatchObject({
      paid: "3.00",
      credited: "0.00",
      balance: "0.00",
      toReturn: "1.00",
    });

    const half = await accepted({ payment: { condition: "credit" } });
    const pay = (amount: string) =>
      as((w) =>
        recordCollection(w, {
          customerId: customer.id,
          method: "cash",
          documents: [{ documentId: half.id, amount }],
        }),
      );
    const { collection } = await pay("2");
    await accept((await credit(half.id, all)).id);
    expect(await paymentOf(half.id)).toMatchObject({
      paid: "2.00",
      credited: "1.00",
      balance: "0.00",
      toReturn: "2.00",
    });
    // Neither paid again, nor owed again.
    await expect(pay("0.01")).rejects.toMatchObject({ status: 409 });
    await expect(as((w) => voidCollection(w, collection.id, { reason: "Error" }))).rejects.toMatchObject({
      status: 409,
    });
  });

  it("two notes of a sale accepted at once both count", async () => {
    const { nail, accepted, credit, accept, stockOf, paymentOf } = await withNotes();
    const document = await accepted({ payment: { condition: "credit" } });
    const one = { ...some, lines: [{ position: 1, quantity: "1" }] };
    const notes = [await credit(document.id, one), await credit(document.id, one)];
    await Promise.all(notes.map(({ id }) => accept(id)));
    expect(await stockOf(nail)).toEqual(["0.0000"]);
    expect(await paymentOf(document.id)).toMatchObject({ credited: "3.00", balance: "0.00" });
  });

  it("nothing comes back if the owner said so, nor twice what left with a guide", async () => {
    const { nail, customer, issue, status, accepted, credit, accept, stockOf } = await withNotes();
    await accept((await credit((await accepted()).id, { ...all, returnsGoods: false })).id);
    expect(await stockOf(nail)).toEqual(["-2.0000"]);
    // It moved no stock when it was issued, but its goods did leave.
    const sale = { type: "factura" as const, customerId: customer.id };
    const { document } = await issue(sale, { movesStock: false });
    await status(document.id, "accepted");
    await accept((await credit(document.id, all)).id);
    expect(await stockOf(nail)).toEqual(["0.0000"]);
  });

  it("goods and customers that were closed or deleted do not stop it", async () => {
    const { as, nail, north, customer, accepted, credit, accept, stockOf } = await withNotes();
    const document = await accepted({ branchId: north });
    const note = await credit(document.id, all);
    await as((w) => updateProduct(w, ["owner"], nail, { active: false }));
    await db.update(party).set({ deletedAt: new Date() }).where(eq(party.id, customer.id));
    await db.update(schema.branch).set({ active: false }).where(eq(schema.branch.id, north));
    await accept(note.id);
    expect(await stockOf(nail)).toEqual(["0.0000"]);
  });

  it("a count between the note and the answer of SUNAT already saw the goods", async () => {
    const { as, nail, main, accepted, credit, accept, stockOf } = await withNotes();
    const document = await accepted();
    const note = await credit(document.id, all);
    const warehouseId = await as((w) => defaultWarehouse(w, main));
    const { id } = await as((w) => startCount(w, { warehouseId, familyId: null, note: null }));
    await as((w) => saveCountLines(w, id, { lines: [{ productId: nail, quantity: "10" }] }));
    await as((w) => applyCount(w, id));
    await accept(note.id);
    expect(await stockOf(nail)).toEqual(["10.0000"]);
  });

  it.each(["rejected", "needs_fix"] as const)(
    "closing one that is %s gives them back, and the sale can be issued again",
    async (state) => {
      const { as, nail, customer, issue, status, stockOf, paymentOf } = await withNotes();
      const sale = { type: "factura" as const, customerId: customer.id, payment: { condition: "credit" as const } };
      const { document } = await issue(sale);
      await status(document.id, state);
      const close = (how: CloseDocumentRequest["as"]) =>
        as((w) =>
          closeDocument(w, document.id, {
            as: how,
            reason: "El RUC estaba mal escrito",
            checkedInSunat: false,
            goods: "returned",
          }),
        );
      await expect(close("accepted")).rejects.toMatchObject({ status: 409 });
      await expect(close("expired")).rejects.toMatchObject({ status: 409 });
      expect(await stockOf(nail)).toEqual(["-2.0000"]);

      const both = await Promise.allSettled([close("superseded"), close("superseded")]);
      expect(both.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
      expect(await stockOf(nail)).toEqual(["0.0000"]);
      expect(await paymentOf(document.id)).toMatchObject({ credited: "3.00", balance: "0.00", toReturn: "0.00" });

      const { document: again } = await issue(sale);
      expect(again.number).toBe(2);
      expect(await stockOf(nail)).toEqual(["-2.0000"]);
      expect(await paymentOf(again.id)).toMatchObject({ balance: "3.00" });
    },
  );

  it("closed by hand when the goods never left, who counted them already saw them", async () => {
    const { as, nail, main, issue, status, stockOf } = await withNotes();
    const { document } = await issue();
    const warehouseId = await as((w) => defaultWarehouse(w, main));
    const { id } = await as((w) => startCount(w, { warehouseId, familyId: null, note: null }));
    await as((w) => saveCountLines(w, id, { lines: [{ productId: nail, quantity: "10" }] }));
    await as((w) => applyCount(w, id));
    await status(document.id, "rejected");
    const how = { as: "cancelled", reason: "No se llegó a vender", checkedInSunat: false } as const;
    await as((w) => closeDocument(w, document.id, { ...how, goods: "never_left" }));
    expect(await stockOf(nail)).toEqual(["10.0000"]);
  });

  it("closed by hand when the goods came back before, and with a count typed late", async () => {
    const { as, nail, main, issue, status, stockOf } = await withNotes();
    const [first, second] = [(await issue()).document, (await issue()).document];
    const warehouseId = await as((w) => defaultWarehouse(w, main));
    const count = async () => (await as((w) => startCount(w, { warehouseId, familyId: null, note: null }))).id;
    const close = (id: string, more: Partial<CloseDocumentRequest>) =>
      as((w) =>
        closeDocument(w, id, { as: "cancelled", reason: "No se llegó a vender", checkedInSunat: false, ...more }),
      );
    const id = await count();
    const returnedAt = new Date().toISOString();
    await as((w) => saveCountLines(w, id, { lines: [{ productId: nail, quantity: "10" }] }));
    await as((w) => applyCount(w, id));
    for (const { id } of [first, second]) await status(id, "rejected");
    await expect(close(first.id, {})).rejects.toMatchObject({ status: 400 });
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
    for (const wrong of ["2020-01-01T00:00:00.000Z", tomorrow]) {
      await expect(close(first.id, { goods: "returned", returnedAt: wrong })).rejects.toMatchObject({ status: 400 });
    }
    await close(first.id, { goods: "returned", returnedAt });
    expect(await stockOf(nail)).toEqual(["10.0000"]);

    const late = await count();
    const countedAt = new Date().toISOString();
    await close(second.id, { goods: "returned" });
    expect(await stockOf(nail)).toEqual(["12.0000"]);
    const lines = [{ productId: nail, quantity: "10", countedAt }];
    await expect(as((w) => saveCountLines(w, late, { lines }))).rejects.toMatchObject({ status: 409 });
  });

  it("one that the customer has is not cancelled by hand, unless SUNAT rejected it", async () => {
    const { as, issue, status } = await withNotes();
    const { document } = await issue();
    await as((w) => addDelivery(w, document.id, { method: "a4" }));
    const how = { as: "cancelled", reason: "No se llegó a vender", checkedInSunat: false, goods: "returned" } as const;
    const close = () => as((w) => closeDocument(w, document.id, how));
    await expect(close()).rejects.toMatchObject({
      status: 409,
      message: "Este comprobante ya se entregó al cliente: no se puede cancelar.",
    });
    await status(document.id, "rejected");
    await close();
  });

  it("a credit note in conflict that a person confirms has its effect, and one closed has none", async () => {
    const { as, nail, accepted, credit, status, stockOf } = await withNotes();
    const document = await accepted();
    const close = async (id: string, how: CloseDocumentRequest["as"]) => {
      await status(id, "conflict");
      const request = { as: how, reason: "Revisado en el portal", checkedInSunat: true };
      await as((w) => closeDocument(w, id, request));
    };
    await close((await credit(document.id, all)).id, "superseded");
    expect(await stockOf(nail)).toEqual(["-2.0000"]);
    // What it credited is free again.
    await close((await credit(document.id, all)).id, "accepted");
    expect(await stockOf(nail)).toEqual(["0.0000"]);
  });

  it("a sale without validity gives back its goods and its debt, only once", async () => {
    const { tenantId, as, nail, issue, customer, accepted, credit, accept, stockOf, paymentOf } = await withNotes();
    const undo = (id: string) =>
      as(async (w) => {
        const [row] = await w.tx.select().from(salesDocument).where(eq(salesDocument.id, id)).for("update");
        if (row) await undoSale(w, row);
      });
    const sale = { type: "factura" as const, customerId: customer.id };
    const { document } = await issue({ ...sale, payment: { condition: "credit" } });
    await db.update(receivable).set({ paid: "1" }).where(eq(receivable.documentId, document.id));
    await Promise.all([undo(document.id), undo(document.id)]);
    await undo(document.id);
    expect(await stockOf(nail)).toEqual(["0.0000"]);
    const payment = { paid: "1.00", credited: "2.00", balance: "0.00", toReturn: "1.00" };
    expect(await paymentOf(document.id)).toMatchObject(payment);
    // Only what it took off the debt: the rest is money to give back.
    const { accounts } = await getStatement(db, tenantId, systemBranches(), { customerId: customer.id });
    expect(accounts[0]).toMatchObject({ charged: "3.00", credited: "2.00" });
    expect(accounts[0]?.entries).toMatchObject([
      { kind: "sale", id: document.id },
      { kind: "credit", id: document.id, amount: "-2.00", documents: [{ series: "F001", number: 1 }] },
    ]);

    // The note that SUNAT was still looking at does nothing any more.
    const third = await accepted();
    const late = await credit(third.id, all);
    await undo(third.id);
    await accept(late.id);
    expect(await paymentOf(third.id)).toMatchObject({ paid: "3.00", credited: "0.00", toReturn: "3.00" });
    expect(await stockOf(nail)).toEqual(["0.0000"]);

    // What a note already gave back cannot come back again, and undoing a note is not this.
    const other = await accepted();
    const note = await credit(other.id, all);
    await accept(note.id);
    await undo(note.id);
    await expect(undo(other.id)).rejects.toThrow("cannot be undone");
    expect(await stockOf(nail)).toEqual(["0.0000"]);
  });
});
