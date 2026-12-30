import { randomUUID } from "node:crypto";
import type { DocumentStatusV1, SaleIssuedV1 } from "@ticketya/contracts";
import { type Database, schema } from "@ticketya/erp-db";
import { and, asc, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadDocuments } from "../scripts/after-restore/documents";
import { parseStatuses } from "../scripts/after-restore/ticketya";
import { FakeProvider } from "../src/einvoicing/fake";
import { handleSales } from "../src/queues/sales";
import { issueCreditNote } from "../src/services/credit-notes";
import { invoiceSale, issueRequestedDocuments } from "../src/services/register-sale-documents";
import { followDocuments } from "../src/services/register-sale-follow";
import { IN_REVIEW_REASONS } from "../src/services/register-sale-reports";
import type { SaleMessage } from "../src/services/register-sales";
import { dispatchJob } from "../src/services/sunat-sending";
import { env, useDb } from "./helpers";
import { type NoteMessage, setUpSales } from "./register-sale-data";

const { documentSeries, product, receivable, recoveredDocument, salesDocument } = schema;
const db = useDb();
afterEach(() => void vi.restoreAllMocks());

type Document = NonNullable<DocumentStatusV1["document"]>;
const ISSUED = new Date(Date.now() - 3 * 3_600_000);
const RUC = { docType: "ruc" as const, docNumber: "20999999027", name: "Cliente S.A." };

async function setUp() {
  const base = await setUpSales(db);
  const { tenantId, sale, drill } = base;
  // As `after-restore numbers` leaves them.
  await db
    .update(documentSeries)
    .set({ nextNumber: 1001, lastNumber: 1000 })
    .where(eq(documentSeries.tenantId, tenantId));
  const newSale = (more: Partial<SaleIssuedV1> = {}) =>
    sale([{ productId: drill, quantity: 2, unitPrice: 5900 }], { requestedDocument: "boleta", ...more });
  /** What TicketYa has of a sale. */
  const statusOf = (
    message: SaleMessage,
    document: Partial<Document> = {},
    more: Partial<DocumentStatusV1> = {},
  ): DocumentStatusV1 => ({
    saleNoteId: message.data.saleNoteId,
    revision: Date.now(),
    document: {
      ...{ id: randomUUID(), type: "boleta", series: "B001", number: 7, pdfPath: null, qrText: null },
      ...{ state: "accepted", total: 11800, reason: null, issuedAt: ISSUED.toISOString(), ...document },
    },
    ...{ void: null, creditNotes: [], ...more },
  });
  const load = (...statuses: DocumentStatusV1[]) => loadWith(0, ...statuses);
  const loadWith = (links: number, ...statuses: DocumentStatusV1[]) => {
    const results = statuses.map((status) => ({ tenant_id: tenantId, status: JSON.stringify(status), links }));
    return loadDocuments(db, parseStatuses(JSON.stringify([{ success: true, results }])), { apply: true });
  };
  const documents = () =>
    db.select().from(salesDocument).where(eq(salesDocument.tenantId, tenantId)).orderBy(asc(salesDocument.id));
  const names = async () => (await documents()).map(({ series, number }) => `${series}-${number}`);
  /** As the queue does. Returns the ones it gave back to try later. */
  const deliver = async (...messages: SaleMessage[]) => {
    const later: string[] = [];
    const batch = { messages: messages.map((body) => ({ body, ack() {}, retry: () => later.push(body.type) })) };
    await handleSales(batch as unknown as MessageBatch<unknown>, env);
    return later;
  };
  const sunat = new FakeProvider();
  let now = Date.now() + 60_000;
  const send = async (documentId: string, on: Database = db) => {
    for (let n = 0; n < 6; n++) {
      const at = await dispatchJob(on, env, { tenantId, documentId }, { provider: sunat, now: () => new Date(now) });
      if (!at) return;
      now = Math.max(now, at.getTime());
    }
  };
  return { ...base, newSale, statusOf, load, loadWith, documents, names, deliver, sunat, send };
}

const creditNote = (more: Partial<DocumentStatusV1["creditNotes"][number]> = {}) => ({
  ...{ id: randomUUID(), series: "BC01", number: 3, pdfPath: null, state: "accepted" as const, amount: 11800 },
  ...more,
});
const VOID = { requestId: null, state: "accepted" as const, reason: null };

describe("a sale that had its document", () => {
  it("gets the same one when it comes again, with no second debt or movement", async () => {
    const { newSale, statusOf, load, documents, names, deliver, saved, movements, left, drill, send, tenantId } =
      await setUp();
    const message = newSale();
    expect(await load(statusOf(message))).toMatchObject([{ name: "B001-7", total: "118.00", what: "again" }]);
    expect(await deliver(message)).toEqual([]);
    expect(await deliver(message)).toEqual([]);
    await issueRequestedDocuments(db, { tenantId });
    expect(await names()).toEqual(["B001-7"]);
    const [document] = await documents();
    expect(document).toMatchObject({ issuedAt: ISSUED, total: "118.00", status: "unknown", movesStock: false });
    expect(await saved(message)).toMatchObject({ status: "invoiced", documentId: document?.id });
    expect(await movements()).toHaveLength(1);
    expect(await left(drill)).toBe(-2);
    expect(await db.select().from(receivable).where(eq(receivable.tenantId, tenantId))).toMatchObject([
      { amount: "118.00", paid: "118.00" },
    ]);
    // The next one goes on after the numbers that were skipped.
    await deliver(newSale());
    expect(await names()).toEqual(["B001-7", "B001-1001"]);
    // Nothing is left to load.
    expect(await load(statusOf(message))).toEqual([]);
    await send(document?.id ?? "");
    expect((await documents())[0]?.status).toBe("accepted");
  });

  it("also when the copy has it without a document", async () => {
    const { newSale, statusOf, load, names, receive, tenantId } = await setUp();
    const message = newSale();
    await receive(message);
    await load(statusOf(message, { state: "pending" }));
    await issueRequestedDocuments(db, { tenantId });
    expect(await names()).toEqual(["B001-7"]);
  });

  it.each([
    ["a boleta that SUNAT has", "boleta", "B001"],
    ["a factura that SUNAT has", "factura", "F001"],
  ] as const)("%s ends as accepted, whatever its file was", async (_name, type, series) => {
    const { newSale, statusOf, load, deliver, documents, sunat, send } = await setUp();
    const message = newSale({ requestedDocument: type, customer: RUC });
    await load(statusOf(message, { type, series }));
    await deliver(message);
    const [document] = await documents();
    if (type === "boleta") sunat.next("conflict");
    else {
      const registered = {
        total: "118.00",
        customerId: RUC.docNumber,
        issueDate: null,
        hash: "the one of the lost file",
      };
      sunat.nextStatus({ kind: "accepted", registered, observations: [], receipt: null });
    }
    await send(document?.id ?? "");
    expect((await documents())[0]).toMatchObject({ status: "accepted", series, number: 7 });
  });

  it("does not get another type by hand, nor another total by itself", async () => {
    const { newSale, statusOf, load, deliver, saved, as, documents } = await setUp();
    const [other, cheaper] = [newSale(), newSale()];
    await load(statusOf(other, { type: "factura", series: "F001" }), statusOf(cheaper, { total: 10000 }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await deliver(other, cheaper);
    // The factura was for somebody whom TicketYa does not know.
    expect(await saved(other)).toMatchObject({ status: "to_invoice", documentProblem: "customer" });
    expect(await saved(cheaper)).toMatchObject({ status: "to_invoice", documentProblem: "amounts" });
    const id = (await saved(other))?.id ?? "";
    await expect(as((w) => invoiceSale(w, id, { type: "boleta" }))).rejects.toThrow(
      "Esta venta ya tiene la factura F001-7",
    );
    expect(await documents()).toEqual([]);
  });

  it("waits for a person if it was not valid, who gives it a new one", async () => {
    const { newSale, statusOf, load, deliver, saved, as, names } = await setUp();
    const message = newSale();
    expect(await load(statusOf(message, { state: "rejected", reason: "RUC de baja." }))).toMatchObject([
      { what: "person" },
    ]);
    await deliver(message);
    const row = await saved(message);
    expect(row).toMatchObject({ status: "to_invoice", documentProblem: "document" });
    expect(row?.documentProblemDetail).toContain("B001-7, que no quedó válido. RUC de baja.");
    await as((w) => invoiceSale(w, row?.id ?? "", {}));
    expect(await names()).toEqual(["B001-1001"]);
  });
});

describe("what the copy has in another way", () => {
  it("the document is of the branch that issued it, though the store has another by now", async () => {
    const { newSale, statusOf, load, deliver, documents, centro, norte, change, saved } = await setUp();
    const message = newSale();
    await load(statusOf(message));
    await change(centro, { storeId: null });
    await change(norte, { storeId: "store-centro" });
    await deliver(message);
    expect(await documents()).toMatchObject([{ series: "B001", number: 7, branchId: centro }]);
    expect(await saved(message)).toMatchObject({ status: "invoiced", branchId: norte });
  });

  it("a series that was created again counts as used", async () => {
    const { newSale, statusOf, load, deliver, tenantId } = await setUp();
    const own = and(eq(documentSeries.tenantId, tenantId), eq(documentSeries.series, "B009"));
    const [old] = await db.select().from(documentSeries).where(eq(documentSeries.tenantId, tenantId));
    await db.insert(documentSeries).values({
      tenantId,
      branchId: old?.branchId ?? "",
      type: "boleta",
      series: "B009",
      nextNumber: 50,
      active: false,
    });
    const message = newSale();
    await load(statusOf(message, { series: "B009" }));
    await deliver(message);
    expect(await db.select().from(documentSeries).where(own)).toMatchObject([{ nextNumber: 50, lastNumber: 49 }]);
  });

  it("waits for a person when a product is not in the copy, who knows if it had IGV", async () => {
    const { sale, statusOf, load, deliver, saved, as, names } = await setUp();
    const message = sale([{ productId: randomUUID(), quantity: 1, unitPrice: 11800 }], { requestedDocument: "boleta" });
    await load(statusOf(message));
    await deliver(message);
    const row = await saved(message);
    expect(row).toMatchObject({ status: "to_invoice", documentProblem: "document" });
    expect(row?.documentProblemDetail).toContain("no está en el respaldo");
    await as((w) => invoiceSale(w, row?.id ?? "", {}));
    expect(await names()).toEqual(["B001-7"]);
  });

  it("a sale that had lost its document waits for a person, and one that stands goes first", async () => {
    const { newSale, statusOf, load, deliver, saved, names } = await setUp();
    const message = newSale();
    const reason = "Se anuló la boleta B001-5. Revisa los datos y emite otra.";
    const lost = { series: null, number: null, issuedAt: null, state: "in_review" as const, reason };
    expect(await load(statusOf(message, lost))).toMatchObject([{ name: "(none)", what: "person" }]);
    await load(statusOf(message, lost));
    await deliver(message);
    expect(await names()).toEqual([]);
    expect(await saved(message)).toMatchObject({ documentProblem: "document", documentProblemDetail: reason });
    const other = newSale();
    await load(statusOf(other, lost));
    await load(statusOf(other, { number: 9 }));
    await deliver(other);
    expect(await names()).toEqual(["B001-9"]);
  });

  it("one in conflict still waits for whoever looks at it in SUNAT's portal", async () => {
    const { newSale, statusOf, load, deliver, documents, saved } = await setUp();
    const message = newSale();
    const reason = IN_REVIEW_REASONS.conflict ?? "";
    await load(statusOf(message, { state: "in_review", reason }));
    await deliver(message);
    expect(await documents()).toMatchObject([{ series: "B001", number: 7, status: "conflict" }]);
    expect(await saved(message)).toMatchObject({ status: "invoiced" });
  });

  it("one that was only waiting for its number is issued as any other", async () => {
    const { newSale, statusOf, load, deliver, names } = await setUp();
    const message = newSale();
    const reason = 'La sucursal "Centro" no tiene una serie activa de boletas.';
    expect(await load(statusOf(message, { series: null, number: null, state: "in_review", reason }))).toEqual([]);
    await deliver(message);
    expect(await names()).toEqual(["B001-1001"]);
  });

  it("a line that was linked after its document is still free text in it", async () => {
    const { sale, linkOf, statusOf, load, deliver, documents, drill, tenantId, left } = await setUp();
    const message = sale([{ quantity: 2, unitPrice: 5900 }], { requestedDocument: "boleta" });
    await db.update(product).set({ igvType: "exempt" }).where(eq(product.tenantId, tenantId));
    await load(statusOf(message, { issuedAt: new Date(Date.UTC(2026, 11, 20, 9)).toISOString() }));
    await deliver(message, linkOf(message, 0, drill));
    expect(await documents()).toMatchObject([{ number: 7, total: "118.00", igv: "18.00" }]);
    expect(await left(drill)).toBe(-2);
  });

  it("waits for the links that it already had, which say if a line had IGV", async () => {
    const { sale, linkOf, statusOf, loadWith, deliver, documents, drill, cable, tenantId } = await setUp();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const message = sale([{ quantity: 2, unitPrice: 5900 }], { requestedDocument: "boleta" });
    await db.update(product).set({ igvType: "exempt" }).where(eq(product.tenantId, tenantId));
    await loadWith(2, statusOf(message, { issuedAt: new Date(Date.UTC(2026, 11, 20, 10, 30)).toISOString() }));
    await deliver(message, linkOf(message, 0, drill, 0));
    expect(await documents()).toEqual([]);
    // Linked again after its document.
    await deliver(linkOf(message, 0, cable, 45));
    expect(await documents()).toMatchObject([{ number: 7, total: "118.00", igv: "0.00" }]);
  });

  it("the document of a second restore goes before the one of the first", async () => {
    const { newSale, voidOf, statusOf, load, deliver, names, saved } = await setUp();
    const message = newSale();
    await load(statusOf(message, { number: 9 }));
    await load(statusOf(message, { number: 100 }));
    await deliver(message);
    expect(await names()).toEqual(["B001-100"]);
    // Nothing is left waiting that could stop its void.
    expect(await deliver(voidOf(message))).toEqual([]);
    expect(await saved(message)).toMatchObject({ status: "void_pending" });
  });

  it("says when the sale has another document, or SUNAT voided the one it has", async () => {
    const { newSale, voidOf, statusOf, load, receive, deliver, documents, tenantId, send, as, saved } = await setUp();
    const [message, blocked] = [newSale(), newSale({ requestedDocument: "factura", customer: null })];
    await receive(message);
    await receive(blocked);
    await issueRequestedDocuments(db, { tenantId });
    await send((await documents())[0]?.id ?? "");
    expect(await load(statusOf(message, { number: 1008 }))).toMatchObject([
      { name: "B001-1008 (B001-1001)", what: "other" },
    ]);
    expect(await load(statusOf(message, { number: 1001, state: "voided" }, { void: VOID }))).toMatchObject([
      { name: "B001-1001", what: "invalid" },
    ]);
    // The void of the sale would leave the other one valid, and without anybody knowing.
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await deliver(voidOf(message))).toEqual(["sale_note.voided"]);
    expect(await saved(message)).toMatchObject({ status: "invoiced" });
    // In the copy it waits for a person, who had corrected it.
    const corrected = { type: "boleta" as const, number: 20 };
    expect(await load(statusOf(blocked, corrected, { creditNotes: [creditNote()] }))).toMatchObject([
      { name: "B001-20", what: "person" },
      { name: "BC01-3", what: "by_hand" },
    ]);
    await as(async (w) => invoiceSale(w, (await saved(blocked))?.id ?? "", { type: "boleta" }));
    expect((await documents()).at(-1)).toMatchObject({ series: "B001", number: 20 });
  });
});

describe("a sale that was void", () => {
  const acceptAll = async (documentIds: string[], send: (id: string) => Promise<void>) => {
    for (const id of documentIds) await send(id);
  };

  it("gets its document and its credit note again, and its goods come back once", async () => {
    const { newSale, voidOf, statusOf, load, deliver, documents, names, saved, left, drill, send, tenantId } =
      await setUp();
    const message = newSale();
    await load(statusOf(message, {}, { void: VOID, creditNotes: [creditNote()] }));
    // Both in one batch: without its document, the void would only bring the goods back.
    expect(await deliver(message, voidOf(message))).toEqual([]);
    expect(await names()).toEqual(["B001-7"]);
    expect(await saved(message)).toMatchObject({ status: "void_pending" });
    await acceptAll(
      (await documents()).map(({ id }) => id),
      send,
    );
    const [job] = await followDocuments(db, tenantId);
    expect(await names()).toEqual(["B001-7", "BC01-3"]);
    await acceptAll(job && "documentId" in job ? [job.documentId] : [], send);
    await followDocuments(db, tenantId);
    expect(await saved(message)).toMatchObject({ status: "voided" });
    expect(await names()).toEqual(["B001-7", "BC01-3"]);
    expect(await left(drill)).toBe(0);
  });

  it("its void waits while the document cannot be issued, also when it comes first", async () => {
    const { newSale, voidOf, statusOf, load, deliver, names, saved, tenantId } = await setUp();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const message = newSale();
    await load(statusOf(message));
    expect(await deliver(voidOf(message))).toEqual(["sale_note.voided"]);
    expect(log.mock.calls.join()).toContain("waits for B001-7");
    expect(await saved(message)).toBeUndefined();
    const own = and(eq(documentSeries.tenantId, tenantId), eq(documentSeries.series, "B001"));
    await db.update(documentSeries).set({ active: false }).where(own);
    // The number is given again also by a series that is not used any more.
    expect(await deliver(message, voidOf(message))).toEqual([]);
    expect(await names()).toEqual(["B001-7"]);
    expect(await saved(message)).toMatchObject({ status: "void_pending" });
  });

  it("does not credit twice what somebody credited in the ERP", async () => {
    const { newSale, voidOf, statusOf, load, deliver, documents, names, saved, send, tenantId } = await setUp();
    const message = newSale();
    await load(statusOf(message, {}, { creditNotes: [creditNote({ amount: 5900 })] }));
    await deliver(message, voidOf(message));
    await acceptAll(
      (await documents()).map(({ id }) => id),
      send,
    );
    expect(await followDocuments(db, tenantId)).toEqual([]);
    expect(await names()).toEqual(["B001-7"]);
    expect(await saved(message)).toMatchObject({ status: "void_pending", documentProblem: "other" });
    expect((await saved(message))?.documentProblemDetail).toContain("hechas en el ERP: BC01-3 por S/ 59.00");
  });

  it("a credit note made by hand keeps its number when somebody issues it again", async () => {
    const { newSale, voidOf, statusOf, load, deliver, documents, names, saved, send, tenantId, as } = await setUp();
    const message = newSale();
    const notes = [creditNote({ amount: 5900 }), creditNote({ number: 4, amount: 5900 })];
    await load(statusOf(message, {}, { void: VOID, creditNotes: notes }));
    await deliver(message, voidOf(message));
    const [document] = await documents();
    await send(document?.id ?? "");
    await followDocuments(db, tenantId);
    expect((await saved(message))?.documentProblemDetail).toContain("BC01-3 por S/ 59.00 y BC01-4 por S/ 59.00");
    // Nor can the owner credit it whole.
    const whole = { reasonCode: "01", reason: "Se anuló la venta", returnsGoods: false } as const;
    await expect(as((w) => issueCreditNote(w, document?.id ?? "", whole))).rejects.toThrow("Emítelas otra vez");
    const lines = [{ position: 1, quantity: "1" }];
    const reason = "Devolvió una unidad";
    const issued = await as((w) =>
      issueCreditNote(w, document?.id ?? "", { reasonCode: "07", reason, lines, returnsGoods: true }),
    );
    await send(issued.document.id);
    const [job] = await followDocuments(db, tenantId);
    // The rest is the one of the void.
    expect(await names()).toEqual(["B001-7", "BC01-3", "BC01-4"]);
    await acceptAll(job && "documentId" in job ? [job.documentId] : [], send);
    await followDocuments(db, tenantId);
    expect(await saved(message)).toMatchObject({ status: "voided" });
  });

  it("that ended without a document gets none, and no credit note of one that SUNAT voided", async () => {
    const { newSale, voidOf, statusOf, load, receive, deliver, documents, names, saved, send, tenantId } =
      await setUp();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cancelled = { number: null, series: null, issuedAt: null, state: "cancelled" as const };
    const [gone, standing, voided] = [newSale(), newSale(), newSale()];
    expect(await load(statusOf(gone, cancelled, { void: VOID }))).toMatchObject([{ what: "void" }]);
    await deliver(gone);
    expect(await names()).toEqual([]);
    expect(await deliver(voidOf(gone))).toEqual([]);
    expect(await saved(gone)).toMatchObject({ status: "voided" });
    for (const message of [standing, voided]) await receive(message);
    await issueRequestedDocuments(db, { tenantId });
    for (const { id } of await documents()) await send(id);
    expect(await load(statusOf(standing, cancelled, { void: VOID }))).toMatchObject([{ what: "invalid" }]);
    const own = (await saved(voided))?.documentId;
    const same = (await documents()).find(({ id }) => id === own)?.number ?? 0;
    expect(await load(statusOf(voided, { number: same, state: "voided" }, { void: VOID }))).toMatchObject([
      { what: "invalid" },
    ]);
    const voids = ["sale_note.voided", "sale_note.voided"];
    expect(await deliver(voidOf(standing), voidOf(voided))).toEqual(voids);
    expect((await names()).filter((name) => name.startsWith("BC"))).toEqual([]);
  });

  it("a credit note in conflict comes back in conflict", async () => {
    const { newSale, voidOf, statusOf, load, deliver, documents, saved, send, tenantId } = await setUp();
    const message = newSale();
    const reason = "Una nota de crédito de su comprobante, BC01-3, tiene un problema con SUNAT.";
    const waiting = { requestId: null, state: "pending" as const, reason };
    await load(statusOf(message, {}, { void: waiting, creditNotes: [creditNote({ state: "pending" })] }));
    await deliver(message, voidOf(message));
    await send((await documents())[0]?.id ?? "");
    await followDocuments(db, tenantId);
    await followDocuments(db, tenantId);
    expect((await documents()).at(-1)).toMatchObject({ series: "BC01", number: 3, status: "conflict" });
    expect(await saved(message)).toMatchObject({ status: "void_pending", documentProblem: "document" });
  });

  it("without a valid document its goods come back by themselves", async () => {
    const { newSale, voidOf, statusOf, load, deliver, names, saved, left, drill } = await setUp();
    const message: NoteMessage = newSale();
    await load(statusOf(message, { state: "voided" }, { void: VOID }));
    expect(await deliver(message, voidOf(message))).toEqual([]);
    expect(await names()).toEqual([]);
    expect(await saved(message)).toMatchObject({ status: "voided" });
    expect(await left(drill)).toBe(0);
  });
});

it("says which documents are of a business that the copy does not have, and changes nothing without --apply", async () => {
  const { newSale, statusOf, tenantId } = await setUp();
  const status = statusOf(newSale());
  const known = await loadDocuments(
    db,
    [
      { tenantId, status, links: 0 },
      { tenantId: "another", status, links: 0 },
    ],
    { apply: false },
  );
  expect(known.map(({ what }) => what)).toEqual(["again", "no_business"]);
  expect(await db.$count(recoveredDocument, eq(recoveredDocument.tenantId, tenantId))).toBe(0);
  expect(() => parseStatuses("[]")).toThrow("is not the answer to documents.sql");
});
