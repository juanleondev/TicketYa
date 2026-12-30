import type { SaleIssuedV1 } from "@ticketya/contracts";
import { schema } from "@ticketya/erp-db";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeProvider, type FakeScenario } from "../src/einvoicing/fake";
import { systemBranches } from "../src/lib/branch-access";
import { closeDocument } from "../src/services/close-document";
import { getCreditable, issueCreditNote } from "../src/services/credit-notes";
import { listPendingRefunds } from "../src/services/refunds";
import { invoiceSale, issueRequestedDocuments, tryToIssue } from "../src/services/register-sale-documents";
import { followDocuments } from "../src/services/register-sale-follow";
import { listRegisterSales } from "../src/services/register-sale-reads";
import { getSalesDocument } from "../src/services/sales-documents";
import { requestVoid } from "../src/services/sales-voids";
import { dispatchJob } from "../src/services/sunat-sending";
import { env, useDb } from "./helpers";
import { setUpSales } from "./register-sale-data";

const { documentSeries, registerSaleDocument, salesDocument, stockMovement } = schema;
const db = useDb();
afterEach(() => void vi.restoreAllMocks());

const CLOSE = { reason: "La venta se emitirá otra vez", checkedInSunat: false } as const;

type Items = Parameters<Awaited<ReturnType<typeof setUpSales>>["sale"]>[0];

/** A sale of 3 drills and 2 cables with a boleta, and a fake SUNAT that is told what to answer. */
async function setUp(items?: (ids: Pick<Awaited<ReturnType<typeof setUpSales>>, "drill" | "cable">) => Items) {
  const base = await setUpSales(db);
  const { tenantId, saved, receive, voidOf, sale, drill, cable, left } = base;
  const sunat = new FakeProvider();
  let clock = Date.now() + 60_000;
  const options = { provider: sunat, now: () => new Date(clock) };
  const message = sale(
    items?.({ drill, cable }) ?? [
      { productId: drill, quantity: 3, unitPrice: 1000 },
      { productId: cable, quantity: 2, unitPrice: 500 },
    ],
    { requestedDocument: "boleta" } satisfies Partial<SaleIssuedV1>,
  );
  const row = async () => {
    const found = await saved(message);
    if (!found) throw new Error("The sale is missing");
    return found;
  };
  /** Sends a document, telling SUNAT what to answer, and lets the sale follow it. Returns what follows. */
  const send = async (documentId: string, ...scenarios: FakeScenario[]) => {
    // After whatever it had to wait to be tried again.
    clock += 60 * 60_000;
    sunat.next(...scenarios);
    await dispatchJob(db, env, { tenantId, documentId }, options);
    return followDocuments(db, tenantId);
  };
  const issue = async (...scenarios: FakeScenario[]) => {
    await receive(message);
    await issueRequestedDocuments(db, { tenantId });
    const documentId = (await row()).documentId ?? "";
    await send(documentId, ...scenarios);
    return documentId;
  };
  const follow = () => followDocuments(db, tenantId);
  const annul = async () => {
    await receive(voidOf(message));
    return follow();
  };
  const notes = () =>
    db
      .select()
      .from(salesDocument)
      .where(
        and(
          eq(salesDocument.tenantId, tenantId),
          inArray(salesDocument.type, ["boleta_credit_note", "factura_credit_note"]),
        ),
      )
      .orderBy(asc(salesDocument.number));
  /** What the sale says, and the stock of both products. */
  const state = async () => [(await row()).status, await left(drill), await left(cable)];
  const refunds = async () =>
    (await listPendingRefunds(db, tenantId, systemBranches(), { page: 1, pageSize: 50 })).total;
  const pass = (minutes: number) => {
    clock += minutes * 60_000;
  };
  return { ...base, message, row, send, issue, follow, annul, notes, state, refunds, pass, options };
}

describe("a sale void at the register", () => {
  it("gets its credit note once, and its goods come back when SUNAT accepts it", async () => {
    const { issue, annul, follow, notes, send, state, refunds } = await setUp();
    const documentId = await issue();
    const jobs = await annul();
    const [note] = await notes();
    expect(jobs).toEqual([{ tenantId: note?.tenantId, documentId: note?.id }]);
    expect(note).toMatchObject({
      ...{ affectedId: documentId, reasonCode: "01", total: "40.00", movesStock: false, issuedBy: null },
      reason: expect.stringMatching(/^Anulación de la venta /),
    });
    expect(await Promise.all([follow(), follow(), follow()])).toEqual([[], [], []]);
    expect(await state()).toEqual(["void_pending", -3, -2]);
    await send(note?.id ?? "");
    expect(await state()).toEqual(["voided", 0, 0]);
    await follow();
    expect(await state()).toEqual(["voided", 0, 0]);
    expect(await notes()).toHaveLength(1);
    // The register gave the money back.
    expect(await refunds()).toBe(0);
  });

  it("only one note although everybody looks at once", async () => {
    const { issue, receive, voidOf, message, follow, notes } = await setUp();
    await issue();
    await receive(voidOf(message));
    await Promise.all([follow(), follow(), follow(), follow()]);
    expect(await notes()).toHaveLength(1);
  });

  it("waits for SUNAT to answer about its document", async () => {
    const { issue, annul, notes, send, row, state } = await setUp();
    const documentId = await issue("unavailable");
    expect(await annul()).toEqual([]);
    expect([await notes(), (await row()).status]).toEqual([[], "void_pending"]);
    const jobs = await send(documentId);
    expect(jobs).toHaveLength(1);
    await send((await notes())[0]?.id ?? "");
    expect(await state()).toEqual(["voided", 0, 0]);
  });

  it("needs no credit note when SUNAT rejects its document", async () => {
    const { issue, annul, notes, send, state } = await setUp();
    const documentId = await issue("unavailable");
    await annul();
    await send(documentId, "rejected");
    expect(await state()).toEqual(["voided", 0, 0]);
    expect(await notes()).toEqual([]);
  });

  it("only credits, and only gives back, what an earlier note did not", async () => {
    const { as, issue, annul, notes, send, state, left, drill } = await setUp();
    const documentId = await issue();
    const partial = await as((w) =>
      issueCreditNote(w, documentId, {
        ...{ reasonCode: "07", reason: "Devolvió uno", returnsGoods: true },
        lines: [{ position: 1, quantity: "1" }],
      }),
    );
    // SUNAT has not answered about that one.
    expect(await annul()).toEqual([]);
    await send(partial.document.id);
    expect(await left(drill)).toBe(-2);
    const note = (await notes())[1];
    expect(note).toMatchObject({ reasonCode: "07", total: "30.00" });
    await send(note?.id ?? "");
    expect(await state()).toEqual(["voided", 0, 0]);
  });

  it("ends at once when it was already credited whole, with its goods back or not", async () => {
    for (const returnsGoods of [true, false]) {
      const { as, issue, annul, notes, send, state } = await setUp();
      const documentId = await issue();
      const input = { reasonCode: "06", reason: "Devolvió todo", returnsGoods } as const;
      const { document } = await as((w) => issueCreditNote(w, documentId, input));
      await send(document.id);
      expect(await state()).toEqual(["invoiced", ...(returnsGoods ? [0, 0] : [-3, -2])]);
      expect(await annul()).toEqual([]);
      expect(await state()).toEqual(["voided", 0, 0]);
      expect(await notes()).toHaveLength(1);
    }
  });

  it("does not send again a note that SUNAT rejected, and ends with the one that someone issues", async () => {
    const { as, issue, annul, notes, send, follow, row, state } = await setUp();
    const documentId = await issue();
    await annul();
    await send((await notes())[0]?.id ?? "", "rejected");
    await follow();
    expect(await notes()).toHaveLength(1);
    expect(await row()).toMatchObject({ status: "void_pending", documentProblem: "document" });
    const input = { reasonCode: "01", reason: "Anulación de la venta", returnsGoods: false } as const;
    const { document } = await as((w) => issueCreditNote(w, documentId, input));
    await send(document.id);
    expect(await state()).toEqual(["voided", 0, 0]);
    expect((await row()).documentProblem).toBeNull();
  });

  it("keeps why its note could not be issued, and tries again", async () => {
    const { tenantId, issue, annul, follow, notes, row, actions } = await setUp();
    await issue();
    const mine = and(eq(documentSeries.tenantId, tenantId), eq(documentSeries.type, "boleta_credit_note"));
    await db.update(documentSeries).set({ active: false }).where(mine);
    expect(await annul()).toEqual([]);
    expect(await row()).toMatchObject({
      ...{ status: "void_pending", documentProblem: "other" },
      documentProblemDetail: expect.stringContaining("serie"),
    });
    await follow();
    expect((await actions()).filter((action) => action === "held")).toHaveLength(1);
    await db.update(documentSeries).set({ active: true }).where(mine);
    expect(await follow()).toHaveLength(1);
    expect(await notes()).toHaveLength(1);
    expect((await row()).documentProblem).toBeNull();
  });

  it("gives back the goods of a line that was linked twice to the same product", async () => {
    const { tenantId, as, issue, receive, linkOf, message, annul, notes, send, state, drill, cable } = await setUp(
      ({ drill }) => [
        { productId: drill, quantity: 3, unitPrice: 1000 },
        { quantity: 2, unitPrice: 500 },
      ],
    );
    const documentId = await issue();
    await receive(linkOf(message, 1, cable, 1));
    await receive(linkOf(message, 1, cable, 2));
    expect(await state()).toEqual(["invoiced", -3, -2]);
    const input = { reasonCode: "07", reason: "Devolvió uno", returnsGoods: true } as const;
    const { document } = await as((w) =>
      issueCreditNote(w, documentId, { ...input, lines: [{ position: 1, quantity: "1" }] }),
    );
    await send(document.id);
    await annul();
    await send((await notes())[1]?.id ?? "");
    expect(await state()).toEqual(["voided", 0, 0]);
    const drills = await db.select().from(stockMovement).where(eq(stockMovement.productId, drill));
    expect(drills.every((row) => row.tenantId === tenantId)).toBe(true);
    expect(drills.map(({ quantity }) => Number(quantity)).sort()).toEqual([-3, 1, 2]);
  });

  it("does not wait for céntimos that no note can credit", async () => {
    const { as, issue, annul, notes, send, state } = await setUp(({ drill, cable }) => [
      { productId: drill, quantity: 100, unitPrice: 5 },
      { productId: cable, quantity: 2, unitPrice: 500 },
    ]);
    const documentId = await issue();
    const input = { reasonCode: "07", reason: "Devolvió casi todo", returnsGoods: true } as const;
    const { document } = await as((w) =>
      issueCreditNote(w, documentId, { ...input, lines: [{ position: 1, quantity: "99" }] }),
    );
    await send(document.id);
    expect(await annul()).toHaveLength(1);
    const note = (await notes())[1];
    expect(note?.total).toBe("10.00");
    await send(note?.id ?? "");
    expect(await state()).toEqual(["voided", 0, 0]);
  });

  it("says when its document, or its note, needs someone, and goes on once it is solved", async () => {
    const { tenantId, issue, annul, notes, follow, row, send, state } = await setUp();
    const set = async (id: string, status: "needs_fix" | "conflict" | "pending" | "accepted") => {
      await db.update(salesDocument).set({ status }).where(eq(salesDocument.id, id));
      return follow();
    };
    const documentId = await issue("unavailable");
    await annul();
    await set(documentId, "needs_fix");
    expect((await row()).documentProblemDetail).toMatch(/^Su comprobante, B\w{3}-1, tiene un problema/);
    const { sales } = await listRegisterSales(db, tenantId, systemBranches(), {
      ...{ page: 1, pageSize: 50, awaitingDocument: "true" },
    });
    expect(sales).toMatchObject([{ status: "void_pending", documentProblem: { code: "document" } }]);
    await set(documentId, "pending");
    expect((await row()).documentProblem).toBeNull();
    await set(documentId, "accepted");
    const [note] = await notes();
    await set(note?.id ?? "", "conflict");
    expect((await row()).documentProblemDetail).toMatch(/^Una nota de crédito de su comprobante, B\w{3}-1/);
    expect(await notes()).toHaveLength(1);
    await set(note?.id ?? "", "pending");
    expect((await row()).documentProblem).toBeNull();
    await send(note?.id ?? "");
    expect(await state()).toEqual(["voided", 0, 0]);
  });

  it("a note that SUNAT rejected to somebody else before does not count as its own", async () => {
    const { as, issue, annul, notes, send, state } = await setUp();
    const documentId = await issue();
    const input = { reasonCode: "07", reason: "Devolvió uno", returnsGoods: false } as const;
    const { document } = await as((w) =>
      issueCreditNote(w, documentId, { ...input, lines: [{ position: 1, quantity: "1" }] }),
    );
    await send(document.id, "rejected");
    expect(await annul()).toHaveLength(1);
    await send((await notes())[1]?.id ?? "");
    expect(await state()).toEqual(["voided", 0, 0]);
  });

  it("leaves no money to give back, also for a document that the ledger does not have", async () => {
    const { tenantId, issue, annul, notes, send, refunds } = await setUp();
    const documentId = await issue();
    // Issued by the version that did not know the ledger.
    await db.execute(sql`alter table register_sale_document disable trigger user`);
    await db.delete(registerSaleDocument).where(eq(registerSaleDocument.documentId, documentId));
    await db.execute(sql`alter table register_sale_document enable trigger user`);
    const creditable = async () => (await getCreditable(db, tenantId, systemBranches(), documentId)).returnedAtRegister;
    expect(await creditable()).toBe(false);
    await annul();
    expect(await creditable()).toBe(true);
    await send((await notes())[0]?.id ?? "");
    expect(await refunds()).toBe(0);
    const { payment } = await getSalesDocument(db, tenantId, systemBranches(), documentId);
    expect(payment?.toReturn).toBe("0.00");
  });

  it("waits for a void of its document that somebody asked for", async () => {
    const { as, tenantId, issue, annul, follow, notes, state, pass, options } = await setUp();
    const documentId = await issue();
    const asked = await as((w) =>
      requestVoid(w, documentId, { reason: "Nadie lo llevó", notDelivered: true, goodsLeft: true }),
    );
    expect(await annul()).toEqual([]);
    for (let n = 0; n < 2; n++) {
      await dispatchJob(db, env, { tenantId, voidId: asked.id }, options);
      pass(2);
    }
    await follow();
    expect(await state()).toEqual(["voided", 0, 0]);
    expect(await notes()).toEqual([]);
  });
});

describe("a sale that stands", () => {
  it("is not issued again by a run that had picked it before SUNAT rejected its document", async () => {
    const { tenantId, issue, row } = await setUp();
    await issue("rejected");
    await tryToIssue(db, { id: (await row()).id, tenantId });
    expect(await row()).toMatchObject({ status: "to_invoice", documentProblem: "document" });
  });

  it("can be issued again when SUNAT rejects its document, never by itself", async () => {
    const { as, tenantId, issue, follow, row, state, refunds, message, receive, voidOf } = await setUp();
    const first = await issue("rejected");
    expect(await row()).toMatchObject({
      ...{ status: "to_invoice", documentId: null, documentProblem: "document" },
      documentProblemDetail: expect.stringMatching(/^SUNAT rechazó la boleta B\w{3}-1\./),
    });
    expect(await issueRequestedDocuments(db, { tenantId })).toEqual([]);
    const { id } = await row();
    const { documentId: second } = await as((w) => invoiceSale(w, id, {}));
    expect(second).not.toBe(first);
    expect(await state()).toEqual(["invoiced", -3, -2]);
    const had = await db.select().from(registerSaleDocument).where(eq(registerSaleDocument.registerSaleId, id));
    expect(had.map(({ documentId }) => documentId).sort()).toEqual([first, second].sort());

    // Closing the first one later says nothing about the sale.
    await as((w) => closeDocument(w, first, { ...CLOSE, as: "superseded" }));
    expect(await follow()).toEqual([]);
    expect(await state()).toEqual(["invoiced", -3, -2]);
    expect(await refunds()).toBe(0);
    await receive(voidOf(message));
    expect((await row()).status).toBe("void_pending");
  });

  it("the same when its owner closes the document, or voids it", async () => {
    const closed = await setUp();
    const wrong = await closed.issue("invalid");
    await closed.as((w) => closeDocument(w, wrong, { ...CLOSE, as: "superseded" }));
    await closed.follow();
    expect(await closed.state()).toEqual(["to_invoice", -3, -2]);
    expect((await closed.row()).documentProblemDetail).toMatch(/^Se cerró la boleta/);
    expect(await closed.refunds()).toBe(0);

    // Void after that, there is nothing to ask SUNAT.
    await closed.annul();
    expect(await closed.state()).toEqual(["voided", 0, 0]);
  });

  it("nothing happens while its document is good or on its way", async () => {
    const { issue, follow, state, send, row } = await setUp();
    const documentId = await issue("unavailable");
    expect(await state()).toEqual(["invoiced", -3, -2]);
    await send(documentId);
    expect(await follow()).toEqual([]);
    expect([(await row()).status, (await row()).documentId]).toEqual(["invoiced", documentId]);
  });
});
