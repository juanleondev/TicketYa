import type { DocumentStatusV1, Message, SaleIssuedV1 } from "@ticketya/contracts";
import { parseMessage } from "@ticketya/contracts";
import { schema } from "@ticketya/erp-db";
import { and, eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeProvider } from "../src/einvoicing/fake";
import { handleSales } from "../src/queues/sales";
import { issueCreditNote } from "../src/services/credit-notes";
import { issueRequestedDocuments } from "../src/services/register-sale-documents";
import { followDocuments } from "../src/services/register-sale-follow";
import { reportAllSales, reportSales } from "../src/services/register-sale-reports";
import { dispatchJob } from "../src/services/sunat-sending";
import { env, useDb } from "./helpers";
import { setUpSales } from "./register-sale-data";

const { registerSaleReport, salesDocument } = schema;
const db = useDb();
afterEach(() => void vi.restoreAllMocks());

const MINUTE = 60_000;
const boleta: Partial<SaleIssuedV1> = { requestedDocument: "boleta" };

/** A business whose TicketYa takes what it is told, or does what `ticketya.answer` says. */
async function setUp() {
  const base = await setUpSales(db);
  const { tenantId, drill, sale, saved, receive } = base;
  const received: DocumentStatusV1[] = [];
  const takeAll = async (messages: Message<"document.status">[]) => messages.map(({ id }) => id);
  const ticketya = { answer: takeAll, takeAll };
  const saveDocumentStatuses = vi.fn(async (_secret: string, tenant: string, sent: unknown[]) => {
    expect(tenant).toBe(tenantId);
    const messages = sent.map((message) => parseMessage(message) as Message<"document.status">);
    const ids = await ticketya.answer(messages);
    received.push(...messages.filter(({ id }) => ids.includes(id)).map(({ data }) => data));
    return ids;
  });
  const connected = { ...env, TICKETYA: { ...env.TICKETYA, saveDocumentStatuses } };
  const report = async () => {
    const before = received.length;
    await reportSales(db, connected, tenantId);
    return received.slice(before);
  };
  const sell = async (more: Partial<SaleIssuedV1> = boleta) => {
    const message = sale([{ productId: drill, quantity: 1, unitPrice: 11_800 }], more);
    await receive(message);
    return message;
  };
  const issue = () => issueRequestedDocuments(db, { tenantId });
  const sunat = new FakeProvider();
  /** Sends the document of a sale to SUNAT. */
  const dispatch = async (documentId: string, minutes = 1) => {
    const now = () => new Date(Date.now() + minutes * MINUTE);
    await dispatchJob(db, env, { tenantId, documentId }, { provider: sunat, now });
  };
  const invoiced = async (more?: Partial<SaleIssuedV1>) => {
    const message = await sell(more);
    await issue();
    return { message, documentId: (await saved(message))?.documentId ?? "" };
  };
  const setStatus = (documentId: string, status: (typeof salesDocument.$inferSelect)["status"]) =>
    db.update(salesDocument).set({ status, sendNextAt: null }).where(eq(salesDocument.id, documentId));
  const reports = () => db.select().from(registerSaleReport).where(eq(registerSaleReport.tenantId, tenantId));
  /** As if the wait of the failed ones were over. */
  const wake = () =>
    db
      .update(registerSaleReport)
      .set({ nextTryAt: new Date(0) })
      .where(eq(registerSaleReport.tenantId, tenantId));
  return {
    ...base,
    ...{ ticketya, connected, saveDocumentStatuses, report, sell, issue, sunat, dispatch, invoiced, setStatus },
    ...{ reports, wake },
  };
}

describe("what TicketYa is told", () => {
  it("a boleta from the sale to SUNAT's answer, once for each change, always with a higher revision", async () => {
    const { sell, issue, saved, dispatch, report } = await setUp();
    const message = await sell();
    const [asked, ...none] = await report();
    expect(none).toEqual([]);
    const { saleNoteId } = message.data;
    expect(asked).toMatchObject({
      ...{ saleNoteId, void: null, creditNotes: [] },
      document: { type: "boleta", state: "pending", series: null, number: null, total: 11_800, issuedAt: null },
    });
    expect(await report()).toEqual([]);

    await issue();
    const documentId = (await saved(message))?.documentId ?? "";
    const [numbered] = await report();
    expect(numbered).toMatchObject({
      document: { id: documentId, series: "B001", number: 1, state: "pending", total: 11_800, reason: null },
    });
    expect(numbered?.document?.issuedAt).not.toBeNull();

    await dispatch(documentId);
    const [accepted] = await report();
    expect(accepted).toMatchObject({ document: { id: documentId, state: "accepted", reason: null } });
    expect(await report()).toEqual([]);
    const revisions = [asked, numbered, accepted].map((status) => status?.revision ?? 0);
    expect(revisions).toEqual([...new Set(revisions)].sort((a, b) => a - b));
  });

  it("only the last state when several changes were not told yet", async () => {
    const { invoiced, dispatch, report } = await setUp();
    const { documentId } = await invoiced();
    await dispatch(documentId);
    expect(await report()).toMatchObject([{ document: { state: "accepted" } }]);
  });

  it("nothing of a sale without a document, until it is void", async () => {
    const { sell, voidOf, receive, report } = await setUp();
    const message = await sell({});
    expect(await report()).toEqual([]);
    const request = voidOf(message);
    await receive(request);
    expect(await report()).toMatchObject([
      { document: null, void: { requestId: request.id, state: "accepted", reason: null } },
    ]);
  });

  it("nothing of a void that came before its sale, and both when it comes", async () => {
    const { sale, drill, voidOf, receive, report } = await setUp();
    const message = sale([{ productId: drill, quantity: 1, unitPrice: 100 }], boleta);
    await receive(voidOf(message));
    expect(await report()).toEqual([]);
    await receive(message);
    expect(await report()).toMatchObject([
      { document: { type: "boleta", state: "cancelled", number: null }, void: { state: "accepted" } },
    ]);
  });

  it("why a document could not be issued, until it is fixed", async () => {
    const { invoiced, report } = await setUp();
    await invoiced({ requestedDocument: "factura" });
    expect(await report()).toMatchObject([
      { document: { type: "factura", state: "in_review", reason: "Para una factura falta el RUC del cliente." } },
    ]);
  });

  it("why SUNAT rejected it", async () => {
    const { invoiced, sunat, dispatch, report } = await setUp();
    const { documentId } = await invoiced();
    sunat.next("rejected");
    await dispatch(documentId);
    const [status] = await report();
    expect(status?.document).toMatchObject({ state: "rejected", number: 1 });
    expect(status?.document?.reason?.length).toBeGreaterThan(10);
  });

  it.each([
    ["sending", "pending", "pending", "pending"],
    ["unknown", "pending", "pending", "pending"],
    ["accepted", "accepted", "accepted", "pending"],
    ["needs_fix", "in_review", "in_review", "pending"],
    ["conflict", "in_review", "in_review", "pending"],
    ["superseded", "in_review", "cancelled", "accepted"],
    ["rejected", "rejected", "rejected", "accepted"],
    ["expired", "in_review", "cancelled", "accepted"],
    ["cancelled", "in_review", "cancelled", "accepted"],
    ["voided", "in_review", "voided", "accepted"],
  ] as const)(
    "a document %s is %s, and %s with a void %s once its sale is void",
    async (status, stands, gone, voided) => {
      const { invoiced, setStatus, voidOf, receive, report } = await setUp();
      const { message, documentId } = await invoiced();
      await setStatus(documentId, status);
      const [before] = await report();
      expect(before).toMatchObject({ document: { state: stands }, void: null });
      expect(before?.document?.reason === null).toBe(stands === "pending" || stands === "accepted");
      await receive(voidOf(message));
      expect(await report()).toMatchObject([{ document: { state: gone }, void: { state: voided } }]);
    },
  );

  it("what a void waits for, once it needs someone", async () => {
    const { tenantId, invoiced, setStatus, voidOf, receive, report } = await setUp();
    const { message, documentId } = await invoiced();
    await receive(voidOf(message));
    expect(await report()).toMatchObject([{ void: { state: "pending", reason: null } }]);
    await setStatus(documentId, "needs_fix");
    await followDocuments(db, tenantId);
    const reason = expect.stringContaining("tiene un problema con SUNAT");
    expect(await report()).toMatchObject([{ void: { state: "pending", reason } }]);
  });

  it("its credit notes, from when they are issued", async () => {
    const { as, invoiced, dispatch, voidOf, receive, report } = await setUp();
    const { message, documentId } = await invoiced();
    await dispatch(documentId);
    await report();
    const note = { reasonCode: "06", reason: "Devolvió todo", returnsGoods: true } as const;
    const { document } = await as((w) => issueCreditNote(w, documentId, note));
    const sent = { id: document.id, series: document.series, number: document.number, amount: 11_800 };
    expect(await report()).toMatchObject([
      { document: { state: "accepted" }, void: null, creditNotes: [{ ...sent, state: "pending" }] },
    ]);
    // The register voids the sale: it is void once SUNAT has the credit note.
    await receive(voidOf(message));
    expect(await report()).toMatchObject([{ void: { state: "pending" }, creditNotes: [{ state: "pending" }] }]);
    await dispatch(document.id);
    expect(await report()).toMatchObject([
      { document: { state: "accepted" }, void: { state: "accepted" }, creditNotes: [{ ...sent, state: "accepted" }] },
    ]);
  });

  it("nothing of what is undone", async () => {
    const { invoiced, report } = await setUp();
    const { documentId } = await invoiced();
    await report();
    const undone = db.transaction(async (tx) => {
      await tx.update(salesDocument).set({ status: "accepted" }).where(eq(salesDocument.id, documentId));
      throw new Error("undone");
    });
    await expect(undone).rejects.toThrow("undone");
    expect(await report()).toEqual([]);
  });
});

describe("when TicketYa does not take it", () => {
  it("keeps it, waits longer each time, and sends the last state", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { invoiced, dispatch, report, reports, wake, ticketya, saveDocumentStatuses } = await setUp();
    const { documentId } = await invoiced();
    ticketya.answer = () => Promise.reject(new Error("down"));
    const waits: number[] = [];
    for (let n = 0; n < 6; n++) {
      await wake();
      await report();
      const [row] = await reports();
      waits.push(Math.round(((row?.nextTryAt.getTime() ?? 0) - Date.now()) / MINUTE));
    }
    expect(waits).toEqual([5, 20, 80, 320, 360, 360]);
    // Not before its time.
    const calls = saveDocumentStatuses.mock.calls.length;
    await report();
    expect(saveDocumentStatuses).toHaveBeenCalledTimes(calls);

    ticketya.answer = ticketya.takeAll;
    // A change does not wait for the others.
    await dispatch(documentId);
    expect(await report()).toMatchObject([{ document: { state: "accepted" } }]);
    expect(await reports()).toMatchObject([{ tries: 0 }]);
  });

  it("confirms only what it took", async () => {
    const { sell, report, wake, ticketya } = await setUp();
    const [one, two] = [await sell(), await sell()];
    ticketya.answer = async (messages) =>
      messages.filter(({ data }) => data.saleNoteId === one.data.saleNoteId).map(({ id }) => id);
    expect(await report()).toMatchObject([{ saleNoteId: one.data.saleNoteId }]);
    ticketya.answer = ticketya.takeAll;
    await wake();
    expect(await report()).toMatchObject([{ saleNoteId: two.data.saleNoteId }]);
  });

  it("sends again what changed while it was being sent", async () => {
    const { invoiced, setStatus, report, ticketya } = await setUp();
    const { documentId } = await invoiced();
    ticketya.answer = async (messages) => {
      ticketya.answer = ticketya.takeAll;
      await setStatus(documentId, "accepted");
      return messages.map(({ id }) => id);
    };
    expect(await report()).toMatchObject([
      { document: { state: "pending", number: 1 } },
      { document: { state: "accepted" } },
    ]);
  });

  it("does not hold back what changed while it was failing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { invoiced, setStatus, report, ticketya } = await setUp();
    const { documentId } = await invoiced();
    ticketya.answer = async () => {
      await setStatus(documentId, "accepted");
      throw new Error("down");
    };
    expect(await report()).toEqual([]);
    ticketya.answer = ticketya.takeAll;
    expect(await report()).toMatchObject([{ document: { state: "accepted" } }]);
  });

  it("sends the same message again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { sell, report, wake, ticketya, saveDocumentStatuses } = await setUp();
    await sell();
    ticketya.answer = () => Promise.reject(new Error("down"));
    await report();
    ticketya.answer = ticketya.takeAll;
    await wake();
    await report();
    const [first, second] = saveDocumentStatuses.mock.calls.map(([, , messages]) => messages);
    expect(second).toEqual(first);
  });

  it("tells the new ones although many old ones are never taken", async () => {
    const { tenantId, sell, report, ticketya } = await setUp();
    for (let n = 0; n < 50; n++) await sell();
    await db
      .update(registerSaleReport)
      .set({ nextTryAt: new Date(0) })
      .where(eq(registerSaleReport.tenantId, tenantId));
    const { data } = await sell();
    ticketya.answer = async (messages) =>
      messages.filter((message) => message.data.saleNoteId === data.saleNoteId).map(({ id }) => id);
    expect(await report()).toMatchObject([{ saleNoteId: data.saleNoteId }]);
  });

  it("goes on with the others when one cannot be built", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { sell, saved, invoiced, setStatus, report } = await setUp();
    const { message, documentId } = await invoiced();
    await setStatus(documentId, "accepted");
    const wrong = await saved(message);
    // The contract refuses a void sale with a valid document that nothing credits.
    await db
      .update(schema.registerSale)
      .set({ status: "voided", voidedAt: new Date(), voidReason: "x" })
      .where(eq(schema.registerSale.id, wrong?.id ?? ""));
    const other = await sell();
    expect(await report()).toMatchObject([{ saleNoteId: other.data.saleNoteId }]);
    expect(errors.mock.calls.join()).toContain(wrong?.id);
  });

  it("the scheduled run finds what was left, of every business", async () => {
    const [a, b] = [await setUp(), await setUp()];
    await a.sell();
    await b.sell();
    const told: string[] = [];
    const saveDocumentStatuses = async (_secret: string, tenantId: string, messages: unknown[]) => {
      told.push(tenantId);
      return messages.map((message) => parseMessage(message).id);
    };
    await reportAllSales(db, { ...env, TICKETYA: { ...env.TICKETYA, saveDocumentStatuses } });
    expect(told).toEqual(expect.arrayContaining([a.tenantId, b.tenantId]));
    expect(await a.report()).toEqual([]);
  });
});

it("a revision never goes back, nor repeats, also when the clock does", async () => {
  const { invoiced, setStatus, report, reports, tenantId } = await setUp();
  const { documentId } = await invoiced();
  await report();
  const ahead = Date.now() + 3_600_000;
  await db.update(registerSaleReport).set({ revision: ahead }).where(eq(registerSaleReport.tenantId, tenantId));
  await setStatus(documentId, "accepted");
  expect((await reports())[0]?.revision).toBe(ahead + 1);
});

it("more sales than fit in one call are all told", async () => {
  const { tenantId, sell, report, saveDocumentStatuses } = await setUp();
  for (let n = 0; n < 60; n++) await sell();
  expect(new Set((await report()).map(({ saleNoteId }) => saleNoteId)).size).toBe(60);
  expect(saveDocumentStatuses.mock.calls.map(([, , messages]) => messages.length)).toEqual([50, 10]);
  const left = sql`${registerSaleReport.confirmedRevision} < ${registerSaleReport.revision}`;
  expect(await db.$count(registerSaleReport, and(eq(registerSaleReport.tenantId, tenantId), left))).toBe(0);
});

it("the number reaches TicketYa with the sale itself, before SUNAT answers", async () => {
  const { sale, drill, connected, saveDocumentStatuses } = await setUp();
  const body = sale([{ productId: drill, quantity: 1, unitPrice: 100 }], boleta);
  const batch = { queue: "ticketya-sales-dev", messages: [{ body, ack: vi.fn(), retry: vi.fn() }] };
  await handleSales(batch as unknown as MessageBatch<unknown>, connected);
  expect(saveDocumentStatuses.mock.calls.flatMap(([, , messages]) => messages)).toMatchObject([
    { type: "document.status", data: { document: { series: "B001", number: 1, state: "pending" } } },
  ]);
});
