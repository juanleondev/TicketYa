import { randomUUID } from "node:crypto";
import type { SaleIssuedV1 } from "@ticketya/contracts";
import { schema } from "@ticketya/erp-db";
import { and, asc, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BranchAccess, systemBranches } from "../src/lib/branch-access";
import { handleSales } from "../src/queues/sales";
import { closeDocument } from "../src/services/close-document";
import { createParty, deleteParty } from "../src/services/parties";
import { invoiceSale, issueRequestedDocuments, spreadDiscount } from "../src/services/register-sale-documents";
import { getRegisterSale, listRegisterSales } from "../src/services/register-sale-reads";
import { type SaleMessage, settleWaitingSales } from "../src/services/register-sales";
import { readSalesDocument } from "../src/services/sales-documents";
import { listSunatAttention } from "../src/services/sunat-attention";
import { env, useDb } from "./helpers";
import { setUpSales } from "./register-sale-data";

const { documentSeries, party, salesDocument } = schema;
const db = useDb();
afterEach(() => void vi.restoreAllMocks());

const RUC = { docType: "ruc" as const, docNumber: "20999999027", name: "Cliente S.A." };
const DNI = { docType: "dni" as const, docNumber: "40404040", name: "Ana Prueba" };

async function setUp() {
  const base = await setUpSales(db);
  const { tenantId, saved, receive } = base;
  const issueAll = () => issueRequestedDocuments(db, { tenantId });
  const documents = () =>
    db.select().from(salesDocument).where(eq(salesDocument.tenantId, tenantId)).orderBy(asc(salesDocument.number));
  const parties = () => db.select().from(party).where(eq(party.tenantId, tenantId));
  /** Everything about the document of a sale. */
  const documentOf = async (message: SaleMessage) =>
    readSalesDocument(db, tenantId, systemBranches(), (await saved(message))?.documentId ?? "");
  /** Receives it and tries its document. */
  const process = async (message: SaleMessage) => {
    await receive(message);
    const jobs = await issueAll();
    return { jobs, sale: await saved(message) };
  };
  const setSeries = (branchId: string, active: boolean) =>
    db
      .update(documentSeries)
      .set({ active })
      .where(and(eq(documentSeries.tenantId, tenantId), eq(documentSeries.branchId, branchId)));
  return { ...base, issueAll, documents, parties, documentOf, process, setSeries };
}

const boleta: Partial<SaleIssuedV1> = { requestedDocument: "boleta" };
const factura: Partial<SaleIssuedV1> = { requestedDocument: "factura", customer: RUC };

it("the panel of SUNAT knows which document is of a register sale", async () => {
  const { tenantId, drill, sale, process } = await setUp();
  const { sale: row } = await process(sale([{ productId: drill, quantity: 1, unitPrice: 1000 }], boleta));
  const later = new Date(Date.now() + 2 * 3_600_000);
  const read = async () =>
    (await listSunatAttention(db, env, tenantId, systemBranches(), { page: 1, pageSize: 50 }, later)).documents;
  expect(await read()).toMatchObject([{ id: row?.documentId, fromRegister: true }]);
});

describe("issuing", () => {
  it("gives the exact total of the sale, with its discounts and céntimos, and moves no more stock", async () => {
    const { tenantId, centro, drill, cable, sale, left, documentOf, process } = await setUp();
    const message = sale(
      [
        { productId: drill, quantity: 3, unitPrice: 333, discount: 10 },
        { productId: cable, quantity: 0.333, unitPrice: 1999 },
        { quantity: 7, unitPrice: 1433, description: "Clavos  surtidos" },
      ],
      { ...factura, discount: 101 },
    );
    const { jobs, sale: row } = await process(message);
    const total = ((message.data as SaleIssuedV1).total / 100).toFixed(2);
    expect(row).toMatchObject({ status: "invoiced", branchId: centro, total, documentProblem: null });
    expect(jobs).toEqual([{ tenantId, documentId: row?.documentId }]);
    const { document, lines, payments } = await documentOf(message);
    expect(document).toMatchObject({
      ...{ type: "factura", total, movesStock: false, issuedBy: null, status: "pending" },
      ...{ customerDocNumber: RUC.docNumber, customerName: RUC.name },
    });
    expect(document.soldAt).toEqual(row?.soldAt);
    expect(document.issuedAt.getTime()).toBeGreaterThan(document.soldAt.getTime());
    expect(lines.map(({ productId, description }) => [productId, description])).toEqual([
      [drill, "Ítem"],
      [cable, "Ítem"],
      [null, "Clavos surtidos"],
    ]);
    expect(payments).toMatchObject([{ method: "cash", amount: total }]);
    expect([await left(drill), await left(cable)]).toEqual([-3, -0.333]);
  });

  it("keeps how it was paid, and owes nothing", async () => {
    const { drill, sale, process, documentOf } = await setUp();
    const pay = (kind: "wallet" | "card" | "transfer" | "cash", amount: number, reference: string | null) => ({
      ...{ id: randomUUID(), kind, methodName: kind, amount, reference },
    });
    const payments = [
      pay("wallet", 500, "OP 1"),
      pay("card", 300, " "),
      pay("transfer", 200, null),
      pay("cash", 0, null),
    ];
    const message = sale([{ productId: drill, quantity: 1, unitPrice: 1000 }], { ...boleta, payments });
    await process(message);
    const saved = await documentOf(message);
    expect(saved.receivable).toMatchObject({ amount: "10.00", paid: "10.00" });
    expect(saved.payments.map(({ method, amount, reference }) => [method, amount, reference]).sort()).toEqual([
      ["card", "3.00", null],
      ["transfer", "2.00", null],
      ["wallet", "5.00", "OP 1"],
    ]);
  });

  it("the same message five times, all at once, gives one document and one stock movement", async () => {
    const { drill, sale, receive, issueAll, documents, movements } = await setUp();
    const message = sale([{ productId: drill, quantity: 1, unitPrice: 1000 }], boleta);
    await Promise.all(Array.from({ length: 5 }, () => receive(message).then(issueAll)));
    await issueAll();
    expect(await documents()).toHaveLength(1);
    expect(await movements()).toHaveLength(1);
  });

  it("issues nothing when no document was asked for", async () => {
    const { drill, sale, process, documents } = await setUp();
    const { jobs, sale: row } = await process(sale([{ productId: drill, quantity: 1, unitPrice: 1000 }]));
    expect([jobs, row?.status, await documents()]).toEqual([[], "to_invoice", []]);
  });

  it("adds a new customer once, also with many sales at once, and never changes the one it has", async () => {
    const { drill, sale, receive, parties, documents, issueAll } = await setUp();
    const buy = (name: string) =>
      sale([{ productId: drill, quantity: 1, unitPrice: 1000 }], { ...boleta, customer: { ...DNI, name } });
    const messages = Array.from({ length: 8 }, (_, n) => buy(`Ana Prueba ${n}`));
    await Promise.all(messages.map(receive));
    await Promise.all([issueAll(), issueAll(), issueAll()]);
    await issueAll();
    expect(await parties()).toHaveLength(1);
    const names = (await documents()).map(({ customerName }) => customerName);
    expect(names).toHaveLength(8);
    expect(new Set(names).size).toBe(1);
  });

  it("registers a deleted customer again", async () => {
    const { as, drill, sale, process, parties } = await setUp();
    const buy = () => sale([{ productId: drill, quantity: 1, unitPrice: 1000 }], { ...boleta, customer: DNI });
    // Refused, so nothing keeps the customer from being deleted.
    const { sale: row } = await process(buy());
    expect(row?.status).toBe("invoiced");
    const [known] = await parties();
    await expect(as((w) => deleteParty(w, known?.id ?? ""))).rejects.toMatchObject({ status: 409 });
    await db
      .update(party)
      .set({ deletedAt: new Date() })
      .where(eq(party.id, known?.id ?? ""));
    expect((await process(buy())).sale?.status).toBe("invoiced");
    expect(await parties()).toHaveLength(2);
  });

  it("waits for its branch, and is issued once its store is linked", async () => {
    const { tenantId, norte, drill, sale, process, change, store, saved, issueAll } = await setUp();
    const message = sale([{ productId: drill, quantity: 1, unitPrice: 1000 }], { ...boleta, ...store("store-new") });
    const { jobs, sale: row } = await process(message);
    expect([jobs, row?.status]).toEqual([[], "waiting"]);
    await change(norte, { storeId: "store-new" });
    await settleWaitingSales(db, tenantId);
    expect(await issueAll()).toHaveLength(1);
    expect(await saved(message)).toMatchObject({ status: "invoiced", branchId: norte });
  });
});

describe("what cannot be issued", () => {
  const line = { quantity: 1, unitPrice: 1000 };
  it.each<[string, Partial<SaleIssuedV1>, object[], string, string]>([
    ["a wrong RUC", { ...factura, customer: { ...RUC, docNumber: "20999999999" } }, [line], "customer", "RUC"],
    ["a factura with a DNI", { ...factura, customer: DNI }, [line], "customer", "falta el RUC"],
    ["a factura for nobody", { ...factura, customer: null }, [line], "customer", "falta el RUC"],
    ["a customer without a name", { ...factura, customer: { ...RUC, name: null } }, [line], "customer", "nombre"],
    ["a name of two letters", { ...factura, customer: { ...RUC, name: "Al" } }, [line], "customer", "corto"],
    ["a number without its type", { ...boleta, customer: { ...DNI, docType: null } }, [line], "customer", "incompleto"],
    ["a large boleta for nobody", boleta, [{ quantity: 1, unitPrice: 70_001 }], "customer", "S/ 700"],
    ["a line given away", boleta, [line, { quantity: 1, unitPrice: 500, discount: 500 }], "amounts", "línea 2"],
    ["a sale for nothing", { ...boleta, discount: 1000, payments: [] }, [line], "amounts", "línea 1"],
    ["prices without IGV", { ...boleta, pricesIncludeIgv: false }, [line], "amounts", "IGV"],
  ])("keeps %s with its reason, and its stock moved", async (_name, more, items, documentProblem, words) => {
    const { drill, sale, process, left, documents, parties, actions, issueAll, saved } = await setUp();
    const message = sale(
      [{ ...line, productId: drill }, ...(items as (typeof line)[])].slice(-Math.max(items.length, 1)),
      more,
    );
    const first = sale([{ ...line, productId: drill }], boleta);
    const { jobs, sale: row } = await process(message);
    expect(jobs).toEqual([]);
    expect(row).toMatchObject({ status: "to_invoice", documentId: null, documentProblem });
    expect(row?.documentProblemDetail).toContain(words);
    expect([await documents(), await parties()]).toEqual([[], []]);
    expect(await actions()).toEqual(["received", "held"]);

    // It does not stop the next one, which gets the first number, nor is it tried again by itself.
    expect((await process(first)).sale).toMatchObject({ status: "invoiced" });
    expect(await documents()).toMatchObject([{ number: 1 }]);
    expect(await issueAll()).toEqual([]);
    expect((await saved(message))?.documentTriedAt).toEqual(row?.documentTriedAt);
    expect(await left(drill)).toBe(-1);
  });

  it("up to S/ 700 a boleta needs no customer, only a name is not one", async () => {
    const { sale, process, documentOf } = await setUp();
    const customer = { docType: null, docNumber: null, name: "Ana" };
    const message = sale([{ quantity: 1, unitPrice: 70_000 }], { ...boleta, customer });
    expect((await process(message)).sale?.status).toBe("invoiced");
    expect((await documentOf(message)).document).toMatchObject({ customerId: null, customerName: null });
  });

  it("a line too small for a document waits for someone, and a noisy quantity does not", async () => {
    const { drill, sale, process } = await setUp();
    const gift = { quantity: 1, unitPrice: 1, description: "Bolsa" };
    const { sale: small } = await process(sale([{ productId: drill, quantity: 1, unitPrice: 5000 }, gift], boleta));
    expect(small).toMatchObject({ status: "to_invoice", documentProblem: "amounts" });
    // What the register sends after weighing 0.14 and adding one more.
    const { sale: noisy } = await process(sale([{ productId: drill, quantity: 0.14 + 1, unitPrice: 5000 }], boleta));
    expect(noisy).toMatchObject({ status: "invoiced", total: "57.00" });
  });

  it("a business with many that fail does not leave the others out", async () => {
    const [many, one] = [await setUp(), await setUp()];
    for (const { centro, setSeries } of [many, one]) await setSeries(centro, false);
    const add = async ({ drill, sale, receive }: typeof many, count: number) => {
      for (let n = 0; n < count; n++) await receive(sale([{ productId: drill, quantity: 1, unitPrice: 100 }], boleta));
    };
    await add(one, 1);
    await one.issueAll();
    await add(many, 205);
    await one.setSeries(one.centro, true);
    await issueRequestedDocuments(db);
    expect(await one.documents()).toHaveLength(1);
  });

  it("without a series it waits and is tried again by itself, saying it once", async () => {
    const { centro, drill, sale, process, setSeries, issueAll, saved, actions, left } = await setUp();
    await setSeries(centro, false);
    const message = sale([{ ...line, productId: drill }], boleta);
    expect((await process(message)).sale).toMatchObject({
      ...{ status: "to_invoice", documentProblem: "other" },
      documentProblemDetail: expect.stringContaining("serie activa"),
    });
    expect(await issueAll()).toEqual([]);
    expect(await actions()).toEqual(["received", "held"]);
    await setSeries(centro, true);
    expect(await issueAll()).toHaveLength(1);
    expect(await saved(message)).toMatchObject({
      status: "invoiced",
      documentProblem: null,
      documentProblemDetail: null,
    });
    expect(await left(drill)).toBe(-1);
  });
});

describe("a void", () => {
  const line = { quantity: 1, unitPrice: 1000 };

  it("before the document: it is never issued, and the stock comes back", async () => {
    const { drill, sale, voidOf, receive, issueAll, saved, documents, left } = await setUp();
    const message = sale([{ ...line, productId: drill }], boleta);
    await receive(message);
    await receive(voidOf(message));
    expect(await issueAll()).toEqual([]);
    expect([(await saved(message))?.status, await documents(), await left(drill)]).toEqual(["voided", [], 0]);
  });

  it("of a document that SUNAT refused gives the stock back at once", async () => {
    const { drill, sale, voidOf, receive, saved, process, left } = await setUp();
    for (const status of ["rejected", "expired", "cancelled"] as const) {
      const message = sale([{ productId: drill, quantity: 1, unitPrice: 1000 }], boleta);
      const { sale: row } = await process(message);
      const id = row?.documentId ?? "";
      await db.update(salesDocument).set({ status }).where(eq(salesDocument.id, id));
      await receive(voidOf(message));
      expect(await saved(message)).toMatchObject({ status: "voided", documentId: id });
      expect(await left(drill)).toBe(0);
    }
  });

  it("of a sale that waited for its document clears the reason", async () => {
    const { drill, sale, voidOf, receive, process, saved, left } = await setUp();
    const message = sale([{ ...line, productId: drill }], { ...factura, customer: null });
    expect((await process(message)).sale?.documentProblem).toBe("customer");
    await receive(voidOf(message));
    expect(await saved(message)).toMatchObject({
      status: "voided",
      documentProblem: null,
      documentProblemDetail: null,
    });
    expect(await left(drill)).toBe(0);
  });

  it("after the document: it stays pending, with the goods still out, once", async () => {
    const { drill, sale, voidOf, receive, process, saved, left, actions } = await setUp();
    const message = sale([{ ...line, productId: drill }], boleta);
    const { sale: row } = await process(message);
    await receive(voidOf(message));
    await receive(voidOf(message));
    expect(await saved(message)).toMatchObject({
      ...{ status: "void_pending", documentId: row?.documentId, voidedAt: expect.any(Date) },
    });
    expect(await left(drill)).toBe(-1);
    expect(await actions()).toEqual(["received", "invoiced", "void_requested"]);
  });

  it("at the same time as the document: one of the two, never both", async () => {
    const { tenantId, drill, sale, voidOf, receive, saved, documents, left } = await setUp();
    const messages = Array.from({ length: 12 }, () => sale([{ ...line, productId: drill }], boleta));
    await Promise.all(messages.map(receive));
    const issue = ({ data }: SaleMessage) => issueRequestedDocuments(db, { tenantId, saleNoteIds: [data.saleNoteId] });
    await Promise.all(messages.flatMap((message) => [issue(message), receive(voidOf(message)), issue(message)]));
    const rows = await Promise.all(messages.map(saved));
    const issued = rows.filter((row) => row?.documentId);
    for (const row of rows) expect(row?.status).toBe(row?.documentId ? "void_pending" : "voided");
    expect(await documents()).toHaveLength(issued.length);
    expect(await left(drill)).toBe(0 - issued.length);
  });
});

describe("by hand", () => {
  const line = { quantity: 1, unitPrice: 1000 };

  it("issues it with another customer or type, once", async () => {
    const { as, drill, sale, process, saved, documents } = await setUp();
    const wrong = sale([{ ...line, productId: drill }], { ...factura, customer: { ...RUC, docNumber: "20999999999" } });
    const id = (await process(wrong)).sale?.id ?? "";
    const good = sale([{ ...line, productId: drill }], factura);
    const customerId = (await process(good)).sale && (await documents())[0]?.customerId;
    await expect(as((w) => invoiceSale(w, id, {}))).rejects.toMatchObject({ status: 409 });
    const results = await Promise.allSettled([
      as((w) => invoiceSale(w, id, { customerId })),
      as((w) => invoiceSale(w, id, { type: "boleta", customerId: null })),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await saved(wrong)).toMatchObject({ status: "invoiced", documentProblem: null });
    expect(await documents()).toHaveLength(2);
  });

  it("refuses a customer that was deleted, or is only a supplier", async () => {
    const { drill, as, sale, process, documents } = await setUp();
    const wrong = { ...factura, customer: { ...RUC, docNumber: "20999999999" } };
    const { sale: row } = await process(sale([{ productId: drill, quantity: 1, unitPrice: 1000 }], wrong));
    const add = async (data: object) => (await as((w) => createParty(w, [], { ...RUC, ...data } as never))).id;
    const deleted = await add({ isCustomer: true });
    await as((w) => deleteParty(w, deleted));
    const supplier = await add({ isSupplier: true });
    const id = row?.id ?? "";
    await expect(as((w) => invoiceSale(w, id, { customerId: deleted }))).rejects.toThrow("Cliente no encontrado.");
    await expect(as((w) => invoiceSale(w, id, { customerId: supplier }))).rejects.toThrow("no está registrado");
    expect(await documents()).toEqual([]);
  });

  it("refuses a sale that is void, waiting, of another branch, or that asked for nothing", async () => {
    const { as, centro, norte, drill, sale, voidOf, receive, saved, store } = await setUp();
    const idOf = async (message: SaleMessage) => (await saved(message))?.id ?? "";
    const invoice = (id: string, branches = systemBranches()) => as((w) => invoiceSale({ ...w, branches }, id, {}));
    const only = (branch: string) => new BranchAccess({ read: [branch], write: [branch] });
    const plain = sale([{ ...line, productId: drill }]);
    const voided = sale([{ ...line, productId: drill }], boleta);
    const waiting = sale([{ ...line, productId: drill }], { ...boleta, ...store("store-new") });
    for (const message of [plain, voided, waiting, voidOf(voided)]) await receive(message);
    await expect(invoice(await idOf(plain))).rejects.toMatchObject({ status: 409 });
    await expect(invoice(await idOf(voided))).rejects.toMatchObject({ status: 409 });
    await expect(invoice(await idOf(waiting))).rejects.toMatchObject({ status: 409 });
    await expect(invoice(await idOf(waiting), only(centro))).rejects.toMatchObject({ status: 404 });
    await expect(invoice(await idOf(plain), only(norte))).rejects.toMatchObject({ status: 404 });
    await expect(invoice(randomUUID())).rejects.toMatchObject({ status: 404 });
  });
});

it("the list and the detail say what document each one has, or why not", async () => {
  const { tenantId, drill, sale, process } = await setUp();
  const one = { productId: drill, quantity: 1, unitPrice: 1000 };
  await process(sale([one], { ...boleta, number: 1 }));
  const { sale: held } = await process(sale([one], { ...factura, customer: null, number: 2 }));
  await process(sale([one], { number: 3 }));
  const list = async (query: object) =>
    (await listRegisterSales(db, tenantId, systemBranches(), { page: 1, pageSize: 50, ...query })).sales;
  expect((await list({ awaitingDocument: "true" })).map(({ number }) => number)).toEqual([2]);
  expect((await list({ awaitingDocument: "false" })).map(({ number }) => number).sort()).toEqual([1, 3]);
  expect(await list({ status: "invoiced" })).toMatchObject([
    { number: 1, document: { type: "boleta", number: 1, status: "pending" }, documentProblem: null },
  ]);
  expect(await getRegisterSale(db, tenantId, systemBranches(), held?.id ?? "")).toMatchObject({
    document: null,
    documentProblem: { code: "customer", message: "Para una factura falta el RUC del cliente." },
  });
});

it("the queue confirms the sale also when its document fails, and sends the others to SUNAT", async () => {
  const { tenantId, drill, sale, saved } = await setUp();
  const one = { productId: drill, quantity: 1, unitPrice: 1000 };
  const [bad, good] = [sale([one], { ...factura, customer: null }), sale([one], boleta)];
  const messages = [bad, good].map((body) => ({ body, ack: vi.fn(), retry: vi.fn() }));
  const [confirmMessages, sendBatch] = [vi.fn(async () => {}), vi.fn(async () => {})];
  await handleSales({ queue: "ticketya-sales-dev", messages } as unknown as MessageBatch<unknown>, {
    ...env,
    TICKETYA: { ...env.TICKETYA, confirmMessages },
    ERP_SENDS: { sendBatch } as unknown as typeof env.ERP_SENDS,
  });
  expect(confirmMessages).toHaveBeenCalledWith("secret", tenantId, [bad.id, good.id]);
  for (const { ack } of messages) expect(ack).toHaveBeenCalledOnce();
  const { documentId } = (await saved(good)) ?? {};
  expect(sendBatch).toHaveBeenCalledWith([{ body: { tenantId, documentId }, delaySeconds: 0 }]);
});

describe("spreadDiscount", () => {
  it.each([
    [[100, 100, 100], 100, [66, 67, 67]],
    [[1, 999], 500, [0, 500]],
    [[500], 500, [0]],
    [[0, 0], 0, [0, 0]],
    [[333, 0, 1], 0, [333, 0, 1]],
  ])("%j less %i is %j", (totals, discount, expected) => {
    expect(spreadDiscount(totals, discount)).toEqual(expected);
  });

  it("always takes the whole discount off, never below zero, also with huge amounts", () => {
    let seed = 7;
    const random = (max: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % (max + 1);
    };
    for (let n = 0; n < 500; n++) {
      const totals = Array.from({ length: 1 + random(30) }, () => random(n % 5 ? 5000 : 99_999_999_999));
      const all = totals.reduce((sum, total) => sum + total, 0);
      const discount = random(all);
      const left = spreadDiscount(totals, discount);
      expect(left.reduce((sum, total) => sum + total, 0)).toBe(all - discount);
      expect(Math.min(...left)).toBeGreaterThanOrEqual(0);
    }
  });
});

it("its document is not closed by hand yet: the sale would stay linked to it, with its goods out", async () => {
  const { as, drill, sale, saved, left, process } = await setUp();
  const message = sale([{ productId: drill, quantity: 1, unitPrice: 5900 }], boleta);
  await process(message);
  const documentId = (await saved(message))?.documentId ?? "";
  await db.update(salesDocument).set({ status: "rejected" }).where(eq(salesDocument.id, documentId));
  const how = { as: "superseded", reason: "El nombre estaba mal", checkedInSunat: false, goods: "returned" } as const;
  await expect(as((w) => closeDocument(w, documentId, how))).rejects.toMatchObject({
    status: 409,
    message: "Este comprobante es de una venta de caja y todavía no se puede cerrar a mano.",
  });
  expect(await left(drill)).toBe(-1);
});
