import { schema } from "@ticketya/erp-db";
import { toLimaDateString } from "@ticketya/shared";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { guideRequestSchema } from "../src/einvoicing/guide";
import { systemBranches } from "../src/lib/branch-access";
import type { Write } from "../src/lib/write";
import type { IssueDespatchGuideRequest } from "../src/schemas/despatch-guides";
import { createBranch, updateBranch } from "../src/services/branches";
import { issueCreditNote } from "../src/services/credit-notes";
import {
  getDespatchGuide,
  issueDespatchGuide,
  readDespatchGuide,
  toGuideRequest,
} from "../src/services/despatch-guides";
import { addInitialIgvRate } from "../src/services/igv-rates";
import { createParty, deleteParty } from "../src/services/parties";
import { units } from "../src/services/product-catalogs";
import { createProduct, updateProduct } from "../src/services/products";
import {
  defaultWarehouse,
  issueSalesDocument,
  readSalesDocument,
  toIssueRequest,
} from "../src/services/sales-documents";
import { cancelTransfer, issueTransferGuide, sendTransfer } from "../src/services/stock-transfers";
import { createTenant, useDb, writeAs } from "./helpers";

const { branch, despatchGuide, despatchGuideLine, salesDocument, stockBalance } = schema;
const db = useDb();
const today = toLimaDateString(new Date());

async function setUp() {
  const { tenantId } = await createTenant(db);
  const as = <T>(run: (w: Write) => Promise<T>) => writeAs(db, tenantId, run);
  await as(addInitialIgvRate);
  const place = { address: "Av. Principal 100", ubigeo: "150101" };
  const main = (await as((w) => createBranch(w, { name: "Centro", establishmentCode: "0000", ...place }))).id;
  // A business cannot be left without branches.
  await as((w) => createBranch(w, { name: "Norte", establishmentCode: "0001" }));
  const unit = await as((w) => units.create(w, { name: "Unidad", sunatCode: "NIU" }));
  const nail = (await as((w) => createProduct(w, ["owner"], { name: "Clavo", unitId: unit.id }))).id;
  const customer = await as((w) =>
    createParty(w, ["owner"], { docType: "ruc", docNumber: "20999999027", name: "Cliente S.A.", isCustomer: true }),
  );
  const input = (more: Partial<IssueDespatchGuideRequest> = {}): IssueDespatchGuideRequest => ({
    branchId: main,
    recipientId: customer.id,
    reason: { kind: "sale", movesStock: true },
    transportDate: today,
    transport: { kind: "public", carrier: { ruc: "20999999001", name: "Transportes", mtcNumber: null } },
    grossWeight: { value: "10", unit: "KGM" },
    packages: 1,
    destination: { address: "Jr. Obra 5", ubigeo: "150102" },
    lines: [{ productId: nail, quantity: "2" }],
    ...more,
  });
  const issue = (more?: Partial<IssueDespatchGuideRequest>) => as((w) => issueDespatchGuide(w, ["owner"], input(more)));
  const sell = () =>
    as((w) =>
      issueSalesDocument(w, {
        branchId: main,
        type: "factura",
        customerId: customer.id,
        currency: "PEN",
        lines: [{ productId: nail, quantity: "2", unitPrice: "1.5" }],
        payment: { condition: "cash", payments: [{ method: "cash" }] },
      }),
    );
  return { tenantId, as, main, nail, customer, issue, sell };
}

it("what the sending needs comes from the saved copies", async () => {
  const { tenantId, issue, sell } = await setUp();
  const { document } = await sell();
  const { guide } = await issue({ salesDocumentId: document.id, note: "Frágil" });
  const request = toGuideRequest(await readDespatchGuide(db, tenantId, systemBranches(), guide.id));
  expect(guideRequestSchema.parse(request)).toMatchObject({
    issuer: { ruc: "20999999991", establishmentCode: "0000" },
    series: "T001",
    number: 1,
    issueDate: today,
    recipient: { idType: "ruc", idNumber: "20999999027", name: "Cliente S.A." },
    reason: { kind: "sale" },
    transport: { kind: "public", handoverDate: today, carrier: { ruc: "20999999001" } },
    grossWeight: { value: "10.000", unit: "KGM" },
    origin: { ubigeo: "150101", address: "Av. Principal 100", establishmentCode: "0000" },
    destination: { ubigeo: "150102", establishmentCode: null },
    lines: [{ code: "000001", description: "Clavo", unit: "NIU", quantity: "2.0000" }],
    relatedDocuments: [{ type: "factura", series: "F001", number: 1 }],
    note: "Frágil",
  });
});

it("30 guides at once get 30 consecutive numbers, and the stock of all of them", async () => {
  const { nail, issue } = await setUp();
  const results = await Promise.all(Array.from({ length: 30 }, () => issue()));
  const numbers = results.map(({ guide }) => guide.number).sort((a, b) => a - b);
  expect(numbers).toEqual(Array.from({ length: 30 }, (_, index) => index + 1));
  const [balance] = await db.select().from(stockBalance).where(eq(stockBalance.productId, nail));
  expect(balance?.quantity).toBe("-60.0000");
});

describe("of a sales document", () => {
  it("not when it does not stand", async () => {
    const { issue, sell } = await setUp();
    const { document } = await sell();
    await db.update(salesDocument).set({ status: "rejected" }).where(eq(salesDocument.id, document.id));
    await expect(issue({ salesDocumentId: document.id })).rejects.toMatchObject({
      status: 409,
      message: "El comprobante F001-1 no es válido: no puede tener una guía.",
    });
  });

  it("not for what a credit note took back, which does not block the rest either", async () => {
    const { as, nail, issue, sell } = await setUp();
    const lines = (quantity: string) => [{ productId: nail, quantity }];
    const accepted = async () => {
      const { document } = await sell();
      await db.update(salesDocument).set({ status: "accepted" }).where(eq(salesDocument.id, document.id));
      return document.id;
    };
    const cancelled = await accepted();
    const note = { reason: "Se anuló", returnsGoods: true };
    await as((w) => issueCreditNote(w, cancelled, { reasonCode: "01", ...note }));
    await expect(issue({ salesDocumentId: cancelled, lines: lines("1") })).rejects.toMatchObject({
      status: 409,
      message: 'Del comprobante F001-1 quedan 0 de "Clavo" por enviar.',
    });

    const half = await accepted();
    await issue({ salesDocumentId: half, lines: lines("1") });
    await as((w) => issueCreditNote(w, half, { reasonCode: "07", ...note, lines: [{ position: 1, quantity: "1" }] }));
    await issue({ salesDocumentId: half, lines: lines("1") });
    await expect(issue({ salesDocumentId: half, lines: lines("1") })).rejects.toMatchObject({ status: 409 });
  });

  it("does not take a deleted customer when the document has none", async () => {
    const { as, main, issue } = await setUp();
    const { document } = await as((w) =>
      issueSalesDocument(w, {
        branchId: main,
        type: "boleta",
        customerId: null,
        currency: "PEN",
        lines: [{ description: "Algo", quantity: "1", unitPrice: "1" }],
        payment: { condition: "cash", payments: [{ method: "cash" }] },
      }),
    );
    const gone = await as((w) =>
      createParty(w, ["owner"], { docType: "dni", docNumber: "12345678", name: "Rosa Prueba", isCustomer: true }),
    );
    await as((w) => deleteParty(w, gone.id));
    const lines = [{ description: "Algo", quantity: "1" }];
    await expect(issue({ salesDocumentId: document.id, recipientId: gone.id, lines })).rejects.toMatchObject({
      status: 404,
    });
  });

  it("a guide that SUNAT refused gives its goods back to the next one", async () => {
    const { issue, sell } = await setUp();
    const { document } = await sell();
    const { guide } = await issue({ salesDocumentId: document.id });
    await expect(issue({ salesDocumentId: document.id })).rejects.toMatchObject({ status: 409 });
    await db.update(despatchGuide).set({ status: "rejected" }).where(eq(despatchGuide.id, guide.id));
    expect((await issue({ salesDocumentId: document.id })).guide.number).toBe(2);
  });
});

it("is never edited or deleted, only its state with SUNAT changes", async () => {
  const { tenantId, issue } = await setUp();
  const { guide } = await issue();
  const mine = and(eq(despatchGuide.tenantId, tenantId), eq(despatchGuide.id, guide.id));
  await expect(db.update(despatchGuide).set({ packages: 2 }).where(mine)).rejects.toThrow();
  await expect(
    db
      .update(despatchGuide)
      .set({ transport: { kind: "private_light" } })
      .where(mine),
  ).rejects.toThrow();
  await expect(db.delete(despatchGuide).where(mine)).rejects.toThrow();
  const lines = eq(despatchGuideLine.guideId, guide.id);
  await expect(db.update(despatchGuideLine).set({ quantity: "1" }).where(lines)).rejects.toThrow();
  await expect(db.delete(despatchGuideLine).where(lines)).rejects.toThrow();
  await db.update(despatchGuide).set({ status: "sending", sendNextAt: null, sendTries: 1 }).where(mine);
});

it("keeps its branch open until it is resolved", async () => {
  const { as, main, issue } = await setUp();
  // Without stock, which would keep it open too.
  const { guide } = await issue({ lines: [{ description: "Muestras", quantity: "1" }] });
  const close = () => as((w) => updateBranch(w, main, { active: false }));
  await expect(close()).rejects.toMatchObject({
    status: 409,
    message: "Esta sucursal tiene guías de remisión que SUNAT todavía no aceptó. Resuélvelas antes de desactivarla.",
  });
  await db.update(despatchGuide).set({ status: "accepted" }).where(eq(despatchGuide.id, guide.id));
  await close();
});

describe("of a transfer", () => {
  async function onTheRoad() {
    const { tenantId, as, main, nail } = await setUp();
    const place = { address: "Jr. Norte 45", ubigeo: "150110" };
    const south = (await as((w) => createBranch(w, { name: "Sur", establishmentCode: "0002", ...place }))).id;
    const [fromWarehouseId, toWarehouseId] = [
      await as((w) => defaultWarehouse(w, main)),
      await as((w) => defaultWarehouse(w, south)),
    ];
    const guide = {
      transportDate: today,
      transport: { kind: "private_light" as const },
      grossWeight: { value: "1", unit: "KGM" as const },
      packages: 1,
    };
    const lines = [{ productId: nail, quantity: "2" }];
    const { transfer } = await as((w) => sendTransfer(w, { fromWarehouseId, toWarehouseId, lines, guide }));
    if (!transfer.guide) throw new Error("no guide");
    const row = eq(despatchGuide.id, transfer.guide.id);
    return { tenantId, as, transfer, guide, row, guideId: transfer.guide.id };
  }

  it("goes to the company itself, with the codes of both branches", async () => {
    const { tenantId, guideId } = await onTheRoad();
    const request = toGuideRequest(await readDespatchGuide(db, tenantId, systemBranches(), guideId));
    expect(guideRequestSchema.parse(request)).toMatchObject({
      recipient: { idType: "ruc", idNumber: "20999999991", name: "Empresa de prueba" },
      reason: { kind: "branch_transfer" },
      origin: { ubigeo: "150101", establishmentCode: "0000" },
      destination: { ubigeo: "150110", address: "Jr. Norte 45", establishmentCode: "0002" },
      relatedDocuments: [],
    });
  });

  it("is not cancelled while SUNAT may have its guide", async () => {
    const { as, transfer, row } = await onTheRoad();
    for (const state of [{ status: "unknown" }, { status: "accepted" }] as const) {
      await db.update(despatchGuide).set(state).where(row);
      await expect(as((w) => cancelTransfer(w, transfer.id, { reason: "No salió" }))).rejects.toMatchObject({
        status: 409,
        message: "SUNAT puede tener la guía T001-1 de este traslado. Anúlala primero.",
      });
    }
    // It was never reported.
    await db.update(despatchGuide).set({ status: "needs_fix", sendTries: 1 }).where(row);
    await as((w) => cancelTransfer(w, transfer.id, { reason: "No salió" }));
  });

  it("gets another guide when SUNAT refused the first one", async () => {
    const { as, transfer, guide, row } = await onTheRoad();
    await db.update(despatchGuide).set({ status: "rejected" }).where(row);
    expect(await as((w) => issueTransferGuide(w, transfer.id, guide))).toMatchObject({ number: 2 });
  });
});

describe("invoiced", () => {
  async function setUpInvoicing() {
    const tenant = await setUp();
    const { tenantId, as, main, customer, issue } = tenant;
    const { guide } = await issue({ lines: [{ productId: tenant.nail, quantity: "5" }] });
    await db.update(despatchGuide).set({ status: "accepted" }).where(eq(despatchGuide.id, guide.id));
    const invoice = async (quantity: string) => {
      const { document } = await as((w) =>
        issueSalesDocument(w, {
          branchId: main,
          type: "factura",
          customerId: customer.id,
          currency: "PEN",
          lines: [{ guide: { id: guide.id, position: 1 }, quantity, unitPrice: "10" }],
          payment: { condition: "cash", payments: [{ method: "cash" }] },
        }),
      );
      return document.id;
    };
    const set = (id: string, status: "accepted" | "rejected") =>
      db.update(salesDocument).set({ status }).where(eq(salesDocument.id, id));
    const left = async () => (await getDespatchGuide(db, tenantId, systemBranches(), guide.id)).lines[0]?.toInvoice;
    return { ...tenant, guide, invoice, set, left };
  }

  it("names the guide to SUNAT, and says that it moved nothing", async () => {
    const { tenantId, invoice } = await setUpInvoicing();
    const saved = await readSalesDocument(db, tenantId, systemBranches(), await invoice("2"));
    expect(saved.document.movesStock).toBe(false);
    expect(toIssueRequest(saved).guides).toEqual(["T001-1"]);
  });

  it("a factura that SUNAT refused gives its units back", async () => {
    const { invoice, set, left } = await setUpInvoicing();
    const id = await invoice("5");
    expect(await left()).toBe("0.0000");
    await set(id, "rejected");
    expect(await left()).toBe("5.0000");
    await invoice("5");
  });

  it("a credit note gives back only what stayed with the customer, once SUNAT accepts it", async () => {
    const { as, invoice, set, left } = await setUpInvoicing();
    const id = await invoice("5");
    await set(id, "accepted");
    const credit = async (quantity: string, returnsGoods: boolean) => {
      const lines = [{ position: 1, quantity }];
      const { document } = await as((w) =>
        issueCreditNote(w, id, { reasonCode: "07", reason: "Se corrige", returnsGoods, lines }),
      );
      return document.id;
    };
    const stayed = await credit("2", false);
    expect(await left()).toBe("0.0000");
    await set(stayed, "accepted");
    expect(await left()).toBe("2.0000");
    await set(await credit("1", true), "accepted");
    expect(await left()).toBe("2.0000");
    // Lowering the price takes no units.
    const less = await as((w) =>
      issueCreditNote(w, id, {
        reasonCode: "09",
        reason: "Precio",
        returnsGoods: false,
        lines: [{ position: 1, amount: "1" }],
      }),
    );
    await set(less.document.id, "accepted");
    expect(await left()).toBe("2.0000");
  });

  it("whatever was closed since the goods left, but nothing new of it", async () => {
    const { as, main, nail, guide, customer, invoice } = await setUpInvoicing();
    await as((w) => updateProduct(w, ["owner"], nail, { active: false }));
    const mixed = (productId?: string) =>
      as((w) =>
        issueSalesDocument(w, {
          branchId: main,
          type: "factura",
          customerId: customer.id,
          currency: "PEN",
          lines: [
            { guide: { id: guide.id, position: 1 }, quantity: "1", unitPrice: "10" },
            { ...(productId ? { productId } : { description: "Flete" }), quantity: "1", unitPrice: "10" },
          ],
          payment: { condition: "cash", payments: [{ method: "cash" }] },
        }),
      );
    await mixed();
    await expect(mixed(nail)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("Clavo") });
    const unit = await as((w) => units.create(w, { name: "Caja", sunatCode: "BX" }));
    const bolt = await as((w) => createProduct(w, ["owner"], { name: "Perno", unitId: unit.id }));
    await mixed(bolt.id);
    // Its last goods left with the guide, so it could be closed before the factura.
    await db.update(branch).set({ active: false }).where(eq(branch.id, main));
    await expect(mixed(bolt.id)).rejects.toMatchObject({ status: 409 });
    await invoice("3");
  });

  it("not once the guide is not valid", async () => {
    const { guide, invoice, left } = await setUpInvoicing();
    await db.update(despatchGuide).set({ status: "voided" }).where(eq(despatchGuide.id, guide.id));
    expect(await left()).toBeNull();
    await expect(invoice("1")).rejects.toMatchObject({
      status: 409,
      message: "La guía T001-1 no es válida para SUNAT: no se puede facturar.",
    });
  });

  it("a guide of that factura takes only its other lines, less what a credit note took back", async () => {
    const { as, main, nail, customer, guide, issue, set } = await setUpInvoicing();
    const { document } = await as((w) =>
      issueSalesDocument(w, {
        branchId: main,
        type: "factura",
        customerId: customer.id,
        currency: "PEN",
        lines: [
          { guide: { id: guide.id, position: 1 }, quantity: "5", unitPrice: "10" },
          { productId: nail, quantity: "3", unitPrice: "10" },
        ],
        payment: { condition: "cash", payments: [{ method: "cash" }] },
      }),
    );
    await set(document.id, "accepted");
    const send = (quantity: string) => issue({ salesDocumentId: document.id, lines: [{ productId: nail, quantity }] });
    await expect(send("4")).rejects.toMatchObject({ status: 409 });
    const lines = [{ position: 2, quantity: "2" }];
    await as((w) =>
      issueCreditNote(w, document.id, { reasonCode: "07", reason: "Devolvió", returnsGoods: true, lines }),
    );
    await expect(send("2")).rejects.toMatchObject({ status: 409 });
    await send("1");
  });
});
