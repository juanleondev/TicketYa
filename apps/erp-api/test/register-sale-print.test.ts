import type { SaleIssuedV1 } from "@ticketya/contracts";
import { printDocumentAnswerSchema, shareDocumentAnswerSchema } from "@ticketya/contracts";
import { schema } from "@ticketya/erp-db";
import { and, eq } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";
import { FakeProvider } from "../src/einvoicing/fake";
import { ErpCatalog } from "../src/entrypoints/catalog";
import { issueRequestedDocuments } from "../src/services/register-sale-documents";
import { printRegisterDocument, shareRegisterDocument } from "../src/services/register-sale-print";
import type { SaleMessage } from "../src/services/register-sales";
import { requestVoid } from "../src/services/sales-voids";
import { dispatchJob, getSignature } from "../src/services/sunat-sending";
import { env, useDb } from "./helpers";
import { setUpSales } from "./register-sale-data";

const { auditLog, documentDelivery, documentLink, salesDocument } = schema;
const db = useDb();
afterEach(() => {
  vi.useRealTimers();
});

const CUSTOMER = { docType: "ruc" as const, docNumber: "20999999027", name: "Cliente S.A." };
const factura: Partial<SaleIssuedV1> = { requestedDocument: "factura", customer: CUSTOMER };
const SELLER = "user-seller";

async function setUp() {
  const base = await setUpSales(db);
  const { tenantId, drill, sale, receive, saved } = base;
  const sunat = new FakeProvider();
  const print = async (
    message: SaleMessage,
    business = tenantId,
    { onlyCheck, preview }: { onlyCheck?: boolean; preview?: boolean } = {},
  ) => {
    const request = { tenantId: business, saleNoteId: message.data.saleNoteId, userId: SELLER, onlyCheck };
    const answer = await printRegisterDocument(db, request, { preview });
    expect(printDocumentAnswerSchema.parse(answer)).toEqual(answer);
    return answer;
  };
  const issue = async (message: SaleMessage) => {
    await receive(message);
    const [job] = await issueRequestedDocuments(db, { tenantId });
    return job && "documentId" in job ? job.documentId : "";
  };
  const send = (documentId: string) => dispatchJob(db, env, { tenantId, documentId }, { provider: sunat });
  const newSale = (more: Partial<SaleIssuedV1> = factura) =>
    sale([{ productId: drill, quantity: 2, unitPrice: 5900, description: "Taladro" }], more);
  /** Issued, signed and accepted. */
  const ready = async () => {
    const message = newSale();
    const documentId = await issue(message);
    await send(documentId);
    return { message, documentId };
  };
  const deliveries = (documentId: string) =>
    db
      .select()
      .from(documentDelivery)
      .where(and(eq(documentDelivery.tenantId, tenantId), eq(documentDelivery.documentId, documentId)));
  const setDocument = (id: string, values: Partial<typeof salesDocument.$inferInsert>) =>
    db.update(salesDocument).set(values).where(eq(salesDocument.id, id));
  return { ...base, print, issue, send, newSale, ready, deliveries, setDocument, saved };
}

it("gives everything the paper needs, and saves once that the customer got it", async () => {
  const { tenantId, print, ready, deliveries } = await setUp();
  const { message, documentId } = await ready();
  const answer = await print(message);
  if (answer.status !== "ready") throw new Error(answer.status);
  const { document } = answer;
  expect(document).toMatchObject({
    ...{ id: documentId, type: "factura", series: "F001", number: 1 },
    customer: CUSTOMER,
    lines: [{ description: "Taladro", quantity: "2.0000", unitName: "Unidad", total: "118.00" }],
    ...{ taxed: "100.00", exempt: "0.00", unaffected: "0.00", igv: "18.00", total: "118.00" },
    words: "SON CIENTO DIECIOCHO CON 00/100 SOLES",
  });
  expect(Number(document.lines[0]?.unitPrice)).toBe(59);
  expect(document.qrText).toBe(
    `${[
      document.issuer.ruc,
      "01",
      "F001",
      1,
      "18.00",
      "118.00",
      document.qrText.split("|")[6],
      "6",
      "20999999027",
    ].join("|")}|${document.hash}`,
  );
  expect(await deliveries(documentId)).toMatchObject([{ method: "80mm", deliveredBy: SELLER }]);

  // A retry, a second copy, or two at once.
  expect(await Promise.all([print(message), print(message)])).toEqual([answer, answer]);
  expect(await deliveries(documentId)).toHaveLength(1);
  const audited = await db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.action, "sales_document.delivered")));
  expect(audited).toMatchObject([{ userId: SELLER, entityId: documentId }]);
});

it("a preview gives the same paper without counting it as given", async () => {
  const { tenantId, print, ready, deliveries } = await setUp();
  const { message, documentId } = await ready();
  const seen = await print(message, tenantId, { preview: true });
  expect(seen).toMatchObject({ status: "ready" });
  expect(await deliveries(documentId)).toEqual([]);
  expect(await print(message)).toEqual(seen);
  expect(await deliveries(documentId)).toHaveLength(1);
});

it("only to know if it can be printed, it saves nothing", async () => {
  const { tenantId, print, newSale, ready, issue, deliveries } = await setUp();
  const unsigned = newSale();
  await issue(unsigned);
  expect(await print(unsigned, tenantId, { onlyCheck: true })).toEqual({ status: "pending" });
  const { message, documentId } = await ready();
  const answer = await print(message, tenantId, { onlyCheck: true });
  expect(answer).toEqual({ status: "available", type: "factura", series: "F001", number: expect.any(Number) });
  expect(await deliveries(documentId)).toEqual([]);
});

it("shares one link, which counts as given, until it is turned off or its key changes", async () => {
  const { tenantId, print, ready, newSale, issue, deliveries } = await setUp();
  const share = async (message: SaleMessage, on = env) => {
    const request = { tenantId, saleNoteId: message.data.saleNoteId, userId: SELLER };
    const answer = await shareRegisterDocument(db, on, request);
    expect(shareDocumentAnswerSchema.parse(answer)).toEqual(answer);
    return answer;
  };
  const unsigned = newSale();
  await issue(unsigned);
  expect(await share(unsigned)).toEqual({ status: "pending" });
  const { message, documentId } = await ready();
  const [first, again] = await Promise.all([share(message), share(message)]);
  expect(first).toEqual({ status: "ready", url: expect.stringContaining(`${env.ERP_APP_URL}/d/`) });
  expect(again).toEqual(first);
  expect(await deliveries(documentId)).toMatchObject([{ method: "link", deliveredBy: SELLER }]);
  // The customer already has it, so its paper does not count again.
  await print(message);
  expect(await deliveries(documentId)).toHaveLength(1);

  await db.update(documentLink).set({ deletedAt: new Date() }).where(eq(documentLink.documentId, documentId));
  const second = await share(message);
  expect(second).toMatchObject({ status: "ready" });
  expect(second).not.toEqual(first);
  const otherKey = { ...env, ERP_SECRETS_KEY: Buffer.alloc(32, 7).toString("base64") };
  const third = await share(message, otherKey);
  expect(third).toMatchObject({ status: "ready" });
  expect(third).not.toEqual(second);
  const links = await db.select().from(documentLink).where(eq(documentLink.documentId, documentId));
  expect(links).toHaveLength(3);
  expect(links.filter(({ deletedAt }) => !deletedAt)).toHaveLength(1);
});

it("does not share the document of a void sale", async () => {
  const { tenantId, ready, setDocument, deliveries } = await setUp();
  const { message, documentId } = await ready();
  await setDocument(documentId, { status: "voided" });
  const request = { tenantId, saleNoteId: message.data.saleNoteId, userId: SELLER };
  expect(await shareRegisterDocument(db, env, request)).toMatchObject({ status: "refused" });
  expect(await deliveries(documentId)).toEqual([]);
});

it("two first prints at once save one delivery", async () => {
  const { print, ready, deliveries } = await setUp();
  const { message, documentId } = await ready();
  await Promise.all([print(message), print(message), print(message)]);
  expect(await deliveries(documentId)).toHaveLength(1);
});

it("a boleta without a customer has none on its paper", async () => {
  const { print, issue, send, newSale } = await setUp();
  const message = newSale({ requestedDocument: "boleta" });
  await send(await issue(message));
  expect(await print(message)).toMatchObject({ status: "ready", document: { type: "boleta", customer: null } });
});

it("waits while the sale did not arrive, has no document, or is not signed", async () => {
  const { tenantId, print, issue, send, newSale, receive, deliveries } = await setUp();
  const message = newSale();
  expect(await print(message)).toEqual({ status: "pending" });
  await receive(message);
  expect(await print(message)).toEqual({ status: "pending" });
  const documentId = await issue(message);
  expect(documentId).not.toBe("");
  expect(await print(message)).toEqual({ status: "pending" });
  expect(await deliveries(documentId)).toEqual([]);
  await send(documentId);
  expect(await print(message)).toMatchObject({ status: "ready" });
  const { systemBranches } = await import("../src/lib/branch-access");
  expect(await getSignature(db, tenantId, systemBranches(), documentId)).toBeTruthy();
});

it("says that the store has no branch yet", async () => {
  const { print, newSale, receive, store } = await setUp();
  const message = newSale({ ...factura, ...store("store-unlinked") });
  await receive(message);
  expect(await print(message)).toMatchObject({ status: "refused", reason: expect.stringContaining("sucursal") });
});

it("says why a document could not be issued", async () => {
  const { print, issue, newSale } = await setUp();
  const message = newSale({ requestedDocument: "factura", customer: { ...CUSTOMER, name: "" } });
  await issue(message);
  expect(await print(message)).toEqual({
    status: "refused",
    reason: "No se pudo emitir. Falta el nombre del cliente.",
  });
});

it("refuses a sale that is void, or that asked for no document", async () => {
  const { print, ready, receive, voidOf, newSale, deliveries } = await setUp();
  const { message, documentId } = await ready();
  await receive(voidOf(message as Parameters<typeof voidOf>[0]));
  expect(await print(message)).toMatchObject({ status: "refused", reason: expect.stringContaining("anulada") });
  expect(await deliveries(documentId)).toEqual([]);

  const plain = newSale({ requestedDocument: null });
  await receive(plain);
  expect(await print(plain)).toMatchObject({ status: "refused", reason: expect.stringContaining("no se pidió") });
});

it("refuses a document that SUNAT did not take, or too late, and one being voided", async () => {
  const { as, print, ready, deliveries, setDocument } = await setUp();
  const { message, documentId } = await ready();
  for (const status of ["rejected", "needs_fix", "conflict", "voided"] as const) {
    await setDocument(documentId, { status });
    expect(await print(message)).toMatchObject({ status: "refused", reason: expect.stringContaining("no se puede") });
  }
  await setDocument(documentId, { status: "accepted" });
  await as((w) => requestVoid(w, documentId, { reason: "Error de prueba", notDelivered: true, goodsLeft: true }));
  expect(await print(message)).toMatchObject({ status: "refused", reason: expect.stringContaining("anulación") });
  expect(await deliveries(documentId)).toEqual([]);

  const late = await ready();
  await setDocument(late.documentId, { status: "pending" });
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 30 * 86_400_000 });
  expect(await print(late.message)).toMatchObject({ status: "refused" });
});

it("once printed it can no longer be voided", async () => {
  const { as, print, ready } = await setUp();
  const { message, documentId } = await ready();
  await print(message);
  const input = { reason: "Error de prueba", notDelivered: true as const, goodsLeft: true };
  await expect(as((w) => requestVoid(w, documentId, input))).rejects.toMatchObject({ status: 409 });
});

it("a void that is being saved when the seller prints stops the paper", async () => {
  const { print, ready, receive, voidOf, deliveries } = await setUp();
  const { message, documentId } = await ready();
  // Whoever saves an answer of SUNAT has the document, so both wait: the void first.
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let printing: ReturnType<typeof print> | undefined;
  let voiding: Promise<void> | undefined;
  await db.transaction(async (tx) => {
    await tx.select().from(salesDocument).where(eq(salesDocument.id, documentId)).for("no key update");
    voiding = receive(voidOf(message as Parameters<typeof voidOf>[0]));
    await new Promise((resolve) => setTimeout(resolve, 300));
    printing = print(message);
    setTimeout(release, 300);
    await gate;
  });
  await voiding;
  expect(await printing).toMatchObject({ status: "refused", reason: expect.stringContaining("anulada") });
  expect(await deliveries(documentId)).toEqual([]);
});

it("another business does not find the sale", async () => {
  const [mine, other] = [await setUp(), await setUp()];
  const { message, documentId } = await mine.ready();
  expect(await mine.print(message, other.tenantId)).toEqual({ status: "pending" });
  expect(await mine.deliveries(documentId)).toEqual([]);
});

it("the entrypoint asks for the shared secret and a whole request", async () => {
  const { tenantId, ready } = await setUp();
  const { message } = await ready();
  const waiting: Promise<unknown>[] = [];
  const context = { waitUntil: (task: Promise<unknown>) => waiting.push(task) } as unknown as ExecutionContext;
  const erp = new ErpCatalog(context, { ...env, ERP_SERVICE_SECRET: "secret" });
  const request = { tenantId, saleNoteId: message.data.saleNoteId, userId: SELLER };
  await expect(erp.printDocument("wrong", request)).rejects.toThrow("Wrong ERP_SERVICE_SECRET");
  await expect(erp.printDocument("secret", { ...request, saleNoteId: "x" })).rejects.toThrow();
  await expect(erp.previewDocument("wrong", request)).rejects.toThrow("Wrong ERP_SERVICE_SECRET");
  expect(await erp.previewDocument("secret", request)).toMatchObject({ status: "ready" });
  expect(await erp.printDocument("secret", request)).toMatchObject({ status: "ready" });
  await Promise.all(waiting);
});
