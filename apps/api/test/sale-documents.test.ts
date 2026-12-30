import { env, exports } from "cloudflare:workers";
import type { DocumentStatusV1, ErpService, Message } from "@ticketya/contracts";
import { samples } from "@ticketya/contracts/samples";
import { createDb, schema } from "@ticketya/db";
import { newId } from "@ticketya/shared";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { documentStatuses, saveDocumentStatuses } from "../src/services/sale-documents";
import { getSaleNoteDetail, listSaleNotes, pushSaleNotes, voidSaleNote } from "../src/services/sale-notes";
import { seedRegister, seedTenant } from "./seed";

const db = createDb(env.DB);
afterEach(() => vi.restoreAllMocks());

async function setup() {
  const { tenantId } = await seedTenant();
  const ids = await seedRegister(tenantId);
  let number = 0;
  const sell = async () => {
    number += 1;
    const id = newId();
    const { accepted } = await pushSaleNotes(db, tenantId, [
      {
        ...{ id, storeId: ids.storeId, registerId: ids.registerId, series: "NV01", number, sellerId: ids.sellerId },
        items: [{ id: newId(), productId: null, description: "Ítem", quantity: 1, unitPrice: 500, discount: 0 }],
        payments: [{ id: newId(), paymentMethodId: ids.cashMethodId, amount: 500 }],
        discount: 0,
        issuedAt: new Date().toISOString(),
        requestedDocument: "boleta",
      },
    ]);
    expect(accepted).toEqual([id]);
    return id;
  };
  const status = (saleNoteId: string, revision: number, more: Partial<DocumentStatusV1> = {}) => ({
    ...samples.documentAccepted,
    ...{ id: newId(), tenantId },
    data: { ...samples.documentAccepted.data, saleNoteId, revision, ...more },
  });
  const save = (...messages: unknown[]) => saveDocumentStatuses(db, tenantId, messages);
  const read = async (id: string) => (await documentStatuses(db, tenantId, [id])).get(id);
  return { tenantId, sell, status, save, read };
}

const pending = { document: { ...samples.documentAccepted.data.document, state: "pending" as const } };

describe("document statuses", () => {
  it("saves the whole status of each sale and says which messages it has", async () => {
    const { sell, status, save, read } = await setup();
    const [one, two] = [await sell(), await sell()];
    const messages = [status(one, 1, pending), status(two, 1)];
    expect(await save(...messages)).toEqual(messages.map(({ id }) => id));
    expect(await read(one)).toEqual(messages[0]?.data);
    expect(await read(two)).toEqual(messages[1]?.data);
  });

  it("never goes backwards, whatever the order, and answers the old ones too", async () => {
    const { sell, status, save, read } = await setup();
    const id = await sell();
    const news = [status(id, 1, pending), status(id, 2), status(id, 3, { document: null })];
    for (const order of [
      [1, 0],
      [0, 1, 1],
      [2, 1, 0],
    ]) {
      for (const index of order) expect(await save(news[index])).toEqual([news[index]?.id]);
    }
    expect(await read(id)).toEqual(news[2]?.data);
    // Also inside one call, and in several at once.
    const later = [status(id, 7), status(id, 9, pending), status(id, 8)];
    expect(await save(...later)).toHaveLength(3);
    await Promise.all([5, 12, 6, 11].map((revision) => save(status(id, revision))));
    expect((await read(id))?.revision).toBe(12);
  });

  it("leaves out what it cannot read or does not have, and saves the others", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { sell, status, save, read } = await setup();
    const other = await setup();
    const [id, foreign] = [await sell(), await other.sell()];
    const good = status(id, 1);
    const refused = [
      "x",
      { ...good, id: newId(), version: 2 },
      { ...good, id: newId(), data: { ...good.data, revision: "Rosa Peña" } },
      { ...good, id: newId(), tenantId: other.tenantId },
      { ...samples.saleVoided, id: newId(), tenantId: good.tenantId },
      status(newId(), 1),
      status(foreign, 1),
    ];
    expect(await save(...refused, good)).toEqual([good.id]);
    expect(await save()).toEqual([]);
    expect(await read(id)).toEqual(good.data);
    expect(await other.read(foreign)).toBeUndefined();
    expect(JSON.stringify(errors.mock.calls)).not.toContain("Rosa Peña");
  });

  it("reads many sales at once, only those of the business", async () => {
    const { tenantId, sell, status, save } = await setup();
    const other = await setup();
    const [id, foreign] = [await sell(), await other.sell()];
    await save(status(id, 1));
    await other.save(other.status(foreign, 1));
    const wanted = [...Array.from({ length: 250 }, newId), id, foreign];
    expect([...(await documentStatuses(db, tenantId, wanted)).keys()]).toEqual([id]);
    expect(await documentStatuses(db, tenantId, [])).toEqual(new Map());
  });

  it("takes a full call through the service of the ERP, and refuses a larger one or a wrong secret", async () => {
    const service = (exports as unknown as { ErpService: ErpService }).ErpService;
    const { tenantId, sell, status, read } = await setup();
    const id = await sell();
    const messages: Message<"document.status">[] = Array.from({ length: 50 }, (_, n) => status(id, n + 1));
    const call = async (secret: string, sent: unknown[]) => {
      try {
        return (await service.saveDocumentStatuses(secret, tenantId, sent)).length;
      } catch (error) {
        return (error as Error).message;
      }
    };
    const secret = "erp-service-secret";
    expect(await call("wrong", messages)).toBe("Wrong ERP_SERVICE_SECRET");
    expect(await call(secret, [...messages, status(id, 51)])).toContain("More than 50");
    expect(await read(id)).toBeUndefined();
    expect(await call(secret, messages)).toBe(50);
    expect((await read(id))?.revision).toBe(50);
  });
});

describe("in the sale notes", () => {
  const query = { page: 1, pageSize: 20 };
  const listed = async (tenantId: string, document?: "pending" | "accepted" | "review" | "voided") => {
    const { saleNotes, total, storeTotals } = await listSaleNotes(db, tenantId, {
      ...query,
      ...(document && { document }),
    });
    expect(total).toBe(saleNotes.length);
    const issued = saleNotes.filter(({ status }) => status === "issued").length;
    expect(storeTotals.reduce((sum, { issuedCount }) => sum + issuedCount, 0)).toBe(issued);
    return saleNotes.map(({ id }) => id).sort();
  };

  it("shows the document in the list and in the detail, and nothing without news of the ERP", async () => {
    const { tenantId, sell, status, save } = await setup();
    const [none, id] = [await sell(), await sell()];
    const creditNote = {
      id: newId(),
      series: "BC01",
      number: 2,
      pdfPath: null,
      state: "accepted" as const,
      amount: 100,
    };
    const refused = { ...creditNote, id: newId(), number: 1, state: "rejected" as const };
    await save(status(id, 1, { creditNotes: [refused, creditNote] }));
    const { type, series, number } = samples.documentAccepted.data.document;
    const document = {
      ...{ type, series, number, state: "accepted", reason: null, void: null, voidReason: null },
      creditNotes: [{ series: "BC01", number: 2, amount: 100, state: "accepted" }],
    };
    const { saleNotes } = await listSaleNotes(db, tenantId, query);
    expect(saleNotes.find((note) => note.id === id)?.document).toEqual(document);
    expect(saleNotes.find((note) => note.id === none)?.document).toBeNull();
    expect((await getSaleNoteDetail(db, tenantId, id)).document).toEqual(document);
  });

  it("filters by the state of the document", async () => {
    const { tenantId, sell, status, save } = await setup();
    const states = ["pending", "accepted", "in_review", "rejected", "voided", "cancelled"] as const;
    const ids: string[] = [];
    for (const [index, state] of states.entries()) {
      ids.push(await sell());
      const document = { ...samples.documentAccepted.data.document, state, reason: "Motivo" };
      const voided = index > 3 ? { requestId: null, state: "accepted" as const, reason: null } : null;
      expect(await save(status(ids[index] ?? "", 1, { document, void: voided }))).toHaveLength(1);
    }
    const without = await sell();
    const [asked, askedAndVoided, known] = [await sell(), await sell(), await sell()];
    await db.update(schema.saleNote).set({ requestedDocument: null }).where(eq(schema.saleNote.id, without));
    await db.update(schema.saleNote).set({ status: "voided" }).where(eq(schema.saleNote.id, askedAndVoided));
    await save(status(known, 1, { document: null }));
    const [pendingId, accepted, inReview, rejected, voided, cancelled] = ids;
    expect(await listed(tenantId, "pending")).toEqual([pendingId, asked, known].sort());
    expect(await listed(tenantId, "accepted")).toEqual([accepted]);
    expect(await listed(tenantId, "review")).toEqual([inReview, rejected].sort());
    expect(await listed(tenantId, "voided")).toEqual([voided, cancelled].sort());
    expect(await listed(tenantId)).toEqual([...ids, without, asked, askedAndVoided, known].sort());
  });

  it("keeps what a pending void waits for apart from the reason of its document", async () => {
    const { tenantId, sell, status, save } = await setup();
    const id = await sell();
    const document = async () => (await getSaleNoteDetail(db, tenantId, id)).document;
    const reason = "SUNAT no aceptó la nota de crédito.";
    await save(status(id, 1, { void: { requestId: null, state: "pending", reason } }));
    expect(await document()).toMatchObject({ reason: null, void: "pending", voidReason: reason });
    await save(status(id, 2, { void: { requestId: null, state: "pending", reason: null } }));
    expect(await document()).toMatchObject({ reason: null, voidReason: null });
    await save(status(id, 3, { void: { requestId: null, state: "rejected", reason } }));
    expect(await document()).toMatchObject({ reason, void: "rejected", voidReason: null });
  });

  it("a void keeps the document as the ERP last said", async () => {
    const { tenantId, sell, status, save } = await setup();
    const id = await sell();
    await save(status(id, 1));
    const [{ seller }] = (await db.query.saleNote
      .findMany({ where: (note, { eq }) => eq(note.id, id) })
      .then((rows) => rows.map((row) => ({ seller: row.sellerId })))) as [{ seller: string }];
    const note = await voidSaleNote(db, tenantId, seller, id, "Se equivocó");
    expect(note).toMatchObject({ status: "voided", document: { state: "accepted", void: null } });
  });
});
