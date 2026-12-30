import { randomUUID } from "node:crypto";
import type { Message, SaleIssuedV1 } from "@ticketya/contracts";
import { parseMessage } from "@ticketya/contracts";
import { samples } from "@ticketya/contracts/samples";
import { schema } from "@ticketya/erp-db";
import { and, asc, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BranchAccess, systemBranches } from "../src/lib/branch-access";
import { handleSales } from "../src/queues/sales";
import { createBranch, updateBranch } from "../src/services/branches";
import { units } from "../src/services/product-catalogs";
import { createProduct, deleteProduct } from "../src/services/products";
import { getRegisterSale, listRegisterSales } from "../src/services/register-sale-reads";
import { receiveSaleMessage, retrySale, type SaleMessage, settleWaitingSales } from "../src/services/register-sales";
import { applyCount, saveCountLines, startCount } from "../src/services/stock-counts";
import { createTenant, env, useDb, writeAs } from "./helpers";

const { auditLog, branch, registerSale, registerSaleItem, stockBalance, stockMovement, ticketyaMessage, warehouse } =
  schema;
const db = useDb();
afterEach(() => void vi.restoreAllMocks());

type Item = Partial<SaleIssuedV1["items"][number]> & Pick<SaleIssuedV1["items"][number], "quantity" | "unitPrice">;

/** A business with two branches, each linked to a store, and two products. */
async function setUp() {
  const { tenantId } = await createTenant(db);
  const as = <T>(run: Parameters<typeof writeAs<T>>[2]) => writeAs(db, tenantId, run);
  const addBranch = async (name: string, establishmentCode: string, storeId: string) =>
    (await as((w) => createBranch(w, { name, establishmentCode, storeId }))).id;
  const centro = await addBranch("Centro", "0000", "store-centro");
  const norte = await addBranch("Norte", "0001", "store-norte");
  const unit = await as((w) => units.create(w, { name: "Unidad", sunatCode: "NIU" }));
  const service = await as((w) => units.create(w, { name: "Servicio", sunatCode: "ZZ" }));
  const add = async (name: string, unitId = unit.id) =>
    (await as((w) => createProduct(w, ["owner"], { name, unitId }))).id;
  const [drill, cable, cut] = [await add("Taladro"), await add("Cable"), await add("Corte", service.id)];

  const sale = (items: Item[], more: Partial<SaleIssuedV1> = {}): SaleMessage => {
    const lines = items.map((item) => {
      const discount = item.discount ?? 0;
      const total = Math.round(item.quantity * item.unitPrice) - discount;
      const productId = item.productId ?? null;
      const source = productId ? ("erp" as const) : ("free_text" as const);
      return { id: randomUUID(), description: "Ítem", source, ...item, productId, discount, total };
    });
    const itemsDiscount = lines.reduce((sum, line) => sum + line.discount, 0);
    const subtotal = lines.reduce((sum, line) => sum + line.total, 0) + itemsDiscount;
    const discount = more.discount ?? 0;
    const total = subtotal - itemsDiscount - discount;
    const data = {
      ...samples.saleWithoutDocument.data,
      saleNoteId: randomUUID(),
      store: { id: "store-centro", name: "Tienda Centro" },
      items: lines,
      subtotal,
      itemsDiscount,
      discount,
      total,
      payments: [{ id: randomUUID(), kind: "cash", methodName: "Efectivo", amount: total, reference: null }],
      ...more,
    };
    return parseMessage({ ...samples.saleWithoutDocument, id: randomUUID(), tenantId, data }) as SaleMessage;
  };
  const voidOf = ({ data }: SaleMessage): SaleMessage => {
    const { saleNoteId, series, number, store } = data;
    const change = { saleNoteId, series, number, store };
    return parseMessage({
      ...samples.saleVoided,
      id: randomUUID(),
      tenantId,
      data: { ...samples.saleVoided.data, ...change },
    }) as SaleMessage;
  };
  const receive = (message: SaleMessage) => receiveSaleMessage(db, message);
  const saved = async ({ data }: SaleMessage) => {
    const [row] = await db
      .select()
      .from(registerSale)
      .where(and(eq(registerSale.tenantId, tenantId), eq(registerSale.saleNoteId, data.saleNoteId)));
    return row;
  };
  const itemsOf = async (message: SaleMessage) =>
    db
      .select()
      .from(registerSaleItem)
      .where(eq(registerSaleItem.registerSaleId, (await saved(message))?.id ?? ""))
      .orderBy(asc(registerSaleItem.position));
  const movements = () =>
    db.select().from(stockMovement).where(eq(stockMovement.tenantId, tenantId)).orderBy(asc(stockMovement.sequence));
  const left = async (productId: string) => {
    const rows = await db.select().from(stockBalance).where(eq(stockBalance.productId, productId));
    return rows.reduce((sum, row) => sum + Number(row.quantity), 0);
  };
  const actions = async () => {
    const rows = await db.select().from(auditLog).where(eq(auditLog.tenantId, tenantId)).orderBy(asc(auditLog.id));
    return rows.filter(({ entity }) => entity === "register_sale").map(({ action }) => action.split(".")[1]);
  };
  const drop = (id: string) => as((w) => deleteProduct(w, id));
  const change = (id: string, input: Parameters<typeof updateBranch>[2]) => as((w) => updateBranch(w, id, input));
  const store = (id: string) => ({ store: { id, name: "Tienda" } });
  return {
    ...{ tenantId, as, centro, norte, drill, cable, cut, sale, voidOf, receive },
    ...{ saved, itemsOf, movements, left, actions, drop, change, store },
  };
}

describe("a sale", () => {
  it("takes its stock from the branch of its store, with the date of the sale", async () => {
    const { norte, drill, cable, sale, receive, saved, itemsOf, movements, left, actions, store } = await setUp();
    const message = sale(
      [
        { productId: drill, quantity: 2, unitPrice: 25_990, discount: 990 },
        { productId: cable, quantity: 12.375, unitPrice: 333 },
      ],
      { ...store("store-norte"), discount: 122 },
    );
    await receive(message);
    const total = 2 * 25_990 - 990 + 4121 - 122;
    expect(await saved(message)).toMatchObject({
      branchId: norte,
      status: "to_invoice",
      waitingReason: null,
      total: (total / 100).toFixed(2),
      discount: "1.22",
      soldAt: new Date(samples.saleWithoutDocument.data.issuedAt),
      requestedDocument: null,
    });
    expect(await itemsOf(message)).toMatchObject([
      {
        position: 1,
        productId: drill,
        quantity: "2.0000",
        unitPrice: "259.9000000",
        discount: "9.90",
        total: "509.90",
      },
      { position: 2, productId: cable, quantity: "12.3750", total: "41.21", problem: null },
    ]);
    expect([await left(drill), await left(cable)]).toEqual([-2, -12.375]);
    expect((await movements())[0]).toMatchObject({
      sourceType: "sale_note",
      sourceId: message.data.saleNoteId,
      reason: "sale",
      userId: null,
      occurredAt: new Date(samples.saleWithoutDocument.data.issuedAt),
    });
    expect(await actions()).toEqual(["received"]);
  });

  it("counts once when it comes five times, some at once, or in another message", async () => {
    const { tenantId, drill, sale, receive, left, movements } = await setUp();
    const message = sale([{ productId: drill, quantity: 3, unitPrice: 100 }]);
    await Promise.all([receive(message), receive(message), receive(message)]);
    await receive(message);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await receive({ ...message, id: randomUUID() });
    expect(log).toHaveBeenCalledOnce();
    expect(await left(drill)).toBe(-3);
    expect(await movements()).toHaveLength(1);
    expect(await db.$count(ticketyaMessage, eq(ticketyaMessage.tenantId, tenantId))).toBe(2);
  });

  it("keeps the lines that move no stock, with the reason, and moves the others", async () => {
    const { drill, cut, sale, receive, saved, itemsOf, movements } = await setUp();
    const message = sale([
      { productId: drill, quantity: 1, unitPrice: 100 },
      { productId: drill, quantity: 2, unitPrice: 90 },
      { productId: cut, quantity: 1, unitPrice: 500 },
      { quantity: 1, unitPrice: 100 },
      { source: "other", quantity: 1, unitPrice: 100 },
      { productId: randomUUID(), quantity: 1, unitPrice: 0 },
    ]);
    await receive(message);
    expect((await itemsOf(message)).map(({ problem }) => problem)).toEqual([
      null,
      null,
      null,
      "free_text",
      "other_catalog",
      "unknown_product",
    ]);
    expect((await movements()).map(({ quantity }) => quantity)).toEqual(["-1.0000", "-2.0000"]);
    expect(await saved(message)).toMatchObject({ status: "to_invoice" });
  });

  it("does not see the products of another business", async () => {
    const [mine, other] = [await setUp(), await setUp()];
    const message = mine.sale([{ productId: other.drill, quantity: 1, unitPrice: 100 }]);
    await mine.receive(message);
    expect((await mine.itemsOf(message))[0]).toMatchObject({ productId: null, problem: "unknown_product" });
    expect(await other.movements()).toEqual([]);
  });

  it("is taken although its product was deleted and its branch closed since then", async () => {
    const { norte, cable, sale, receive, saved, left, drop, change, store } = await setUp();
    await drop(cable);
    await change(norte, { active: false });
    const message = sale([{ productId: cable, quantity: 1, unitPrice: 100 }], store("store-norte"));
    await receive(message);
    expect(await saved(message)).toMatchObject({ status: "to_invoice", branchId: norte });
    expect(await left(cable)).toBe(-1);
  });

  it("from a register with its clock ahead does not leave stock in the future", async () => {
    const { drill, sale, receive, saved, movements } = await setUp();
    const issuedAt = new Date(Date.now() + 86_400_000).toISOString();
    const message = sale([{ productId: drill, quantity: 1, unitPrice: 100 }], { issuedAt });
    await receive(message);
    expect((await saved(message))?.soldAt?.toISOString()).toBe(issuedAt);
    expect((await movements())[0]?.occurredAt.getTime()).toBeLessThanOrEqual(Date.now());
  });
});

describe("a sale of a store without a branch", () => {
  it("waits, and takes its stock once the store is linked", async () => {
    const { norte, drill, sale, receive, saved, left, actions, change, store } = await setUp();
    const message = sale([{ productId: drill, quantity: 4, unitPrice: 100 }], store("store-new"));
    await receive(message);
    expect(await saved(message)).toMatchObject({ status: "waiting", waitingReason: "no_branch", branchId: null });
    await settleWaitingSales(db);
    expect(await left(drill)).toBe(0);

    await change(norte, { storeId: "store-new" });
    await Promise.all([settleWaitingSales(db), settleWaitingSales(db)]);
    expect(await saved(message)).toMatchObject({ status: "to_invoice", waitingReason: null, branchId: norte });
    expect(await left(drill)).toBe(-4);
    expect(await actions()).toEqual(["received", "settled"]);
  });

  it("moves nothing when it is voided while it waits", async () => {
    const { norte, drill, sale, voidOf, receive, saved, movements, change, store } = await setUp();
    const message = sale([{ productId: drill, quantity: 4, unitPrice: 100 }], store("store-new"));
    await receive(message);
    await receive(voidOf(message));
    await change(norte, { storeId: "store-new" });
    await settleWaitingSales(db);
    expect(await saved(message)).toMatchObject({ status: "voided", waitingReason: null });
    expect(await movements()).toEqual([]);
  });
});

describe("a void", () => {
  it("gives the stock back once, however many times it comes", async () => {
    const { drill, sale, voidOf, receive, saved, left, movements, actions } = await setUp();
    const message = sale([{ productId: drill, quantity: 3, unitPrice: 100 }]);
    await receive(message);
    const first = voidOf(message);
    await Promise.all([receive(first), receive(first), receive(voidOf(message))]);
    expect(await saved(message)).toMatchObject({
      status: "voided",
      voidReason: "El cliente devolvió la compra",
      voidedBy: "Administradora de prueba",
    });
    expect(await left(drill)).toBe(0);
    expect(await movements()).toHaveLength(2);
    expect(await actions()).toEqual(["received", "voided"]);
  });

  it("that comes before its sale is kept, and then the sale moves nothing", async () => {
    const { centro, drill, sale, voidOf, receive, saved, itemsOf, movements } = await setUp();
    const message = sale([{ productId: drill, quantity: 3, unitPrice: 100 }]);
    await receive(voidOf(message));
    expect(await saved(message)).toMatchObject({ status: "awaiting_sale", total: null });
    await receive(message);
    expect(await saved(message)).toMatchObject({ status: "voided", total: "3.00", branchId: centro });
    expect(await itemsOf(message)).toHaveLength(1);
    expect(await movements()).toEqual([]);
  });

  it("at the same time as its sale leaves the stock as it was", async () => {
    const { drill, sale, voidOf, receive, saved, left } = await setUp();
    const messages = Array.from({ length: 10 }, () => sale([{ productId: drill, quantity: 1, unitPrice: 100 }]));
    await Promise.all(messages.flatMap((message) => [receive(message), receive(voidOf(message))]));
    for (const message of messages) expect(await saved(message)).toMatchObject({ status: "voided", total: "1.00" });
    expect(await left(drill)).toBe(0);
  });
});

describe("the queue", () => {
  /** What the consumer does with each message, and what it confirms to TicketYa. */
  async function consume(bodies: unknown[], confirm?: () => Promise<void>, readMessage = env.TICKETYA.readMessage) {
    const messages = bodies.map((body) => ({ body, ack: vi.fn(), retry: vi.fn() }));
    const confirmMessages = vi.fn(confirm ?? (async () => {}));
    const batch = { queue: "ticketya-sales-dev", messages } as unknown as MessageBatch<unknown>;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await handleSales(batch, { ...env, TICKETYA: { ...env.TICKETYA, confirmMessages, readMessage } });
    const results = messages.map(({ ack, retry }) => `${ack.mock.calls.length} ack, ${retry.mock.calls.length} retry`);
    return { results, confirmed: confirmMessages.mock.calls, errors: errors.mock.calls.flat().map(String) };
  }
  const [ACK, RETRY] = ["1 ack, 0 retry", "0 ack, 1 retry"];

  it("confirms what it saved, by business, and only that", async () => {
    const [a, b] = [await setUp(), await setUp()];
    const [one, two] = [a.sale([{ quantity: 1, unitPrice: 100 }]), a.sale([{ quantity: 1, unitPrice: 100 }])];
    const other = b.sale([{ quantity: 1, unitPrice: 100 }]);
    const newer = { ...one, id: randomUUID(), version: 2 };
    const unknown = { ...one, id: randomUUID(), type: "sale_note.paid" };
    const wrong = { ...one, id: randomUUID(), data: { ...one.data, series: "Rosa Peña" } };
    const link = { ...samples.itemLinked, id: randomUUID(), tenantId: a.tenantId } satisfies Message;
    const { results, confirmed, errors } = await consume([one, newer, unknown, wrong, link, "x", two, other]);
    expect(results).toEqual([ACK, RETRY, RETRY, RETRY, RETRY, RETRY, ACK, ACK]);
    expect(confirmed).toEqual([
      ["secret", a.tenantId, [one.id, two.id]],
      ["secret", b.tenantId, [other.id]],
    ]);
    expect(errors).toHaveLength(5);
    expect(errors.join()).not.toContain("Rosa Peña");
  });

  it("does not confirm a sale it could not save: the business has no company yet", async () => {
    const { sale } = await setUp();
    const message = { ...sale([{ quantity: 1, unitPrice: 100 }]), tenantId: `t-${randomUUID()}` };
    const { results, confirmed } = await consume([message]);
    expect(results).toEqual([RETRY]);
    expect(confirmed).toEqual([]);
  });

  it("asks TicketYa for a sale too big for the queue, and waits when it cannot give it", async () => {
    const { tenantId, drill, sale, saved, left } = await setUp();
    const whole = sale([
      { productId: drill, quantity: 1, unitPrice: 100 },
      ...Array.from({ length: 499 }, () => ({ quantity: 1, unitPrice: 100, description: "ñ".repeat(300) })),
    ]);
    const notice = { ...samples.largeSale, id: whole.id, tenantId };
    const readMessage = vi.fn(async (): Promise<unknown> => whole);
    const read = (answer: () => Promise<unknown>) =>
      consume([notice], undefined, readMessage.mockImplementation(answer));
    for (const answer of [
      () => Promise.reject(new Error("down")),
      async () => null,
      async () => notice,
      async () => ({ ...whole, id: randomUUID() }),
      async () => ({ ...whole, tenantId: "other" }),
    ]) {
      expect(await read(answer)).toMatchObject({ results: [RETRY], confirmed: [] });
    }
    expect(await saved(whole)).toBeUndefined();

    const { results, confirmed } = await read(async () => whole);
    expect(results).toEqual([ACK]);
    expect(confirmed).toEqual([["secret", tenantId, [whole.id]]]);
    expect(readMessage).toHaveBeenLastCalledWith("secret", tenantId, whole.id);
    expect(await saved(whole)).toMatchObject({ status: "to_invoice", total: "500.00" });
    expect(await left(drill)).toBe(-1);
  });

  it("tries again when TicketYa does not take the confirmation, without moving the stock twice", async () => {
    const { drill, sale, left } = await setUp();
    const message = sale([{ productId: drill, quantity: 1, unitPrice: 100 }]);
    const down = () => Promise.reject(new Error("down"));
    expect((await consume([message], down)).results).toEqual([RETRY]);
    expect((await consume([message])).results).toEqual([ACK]);
    expect(await left(drill)).toBe(-1);
  });
});

it("a branch is not lost from a sale when its store is linked elsewhere", async () => {
  const { centro, norte, drill, sale, receive, saved, change } = await setUp();
  const message = sale([{ productId: drill, quantity: 1, unitPrice: 100 }]);
  await receive(message);
  await change(centro, { storeId: null });
  await change(norte, { storeId: "store-centro" });
  expect(await saved(message)).toMatchObject({ branchId: centro });
  expect(await db.$count(branch, eq(branch.storeId, "store-centro"))).toBeGreaterThan(0);
});

describe("reading and retrying", () => {
  const everywhere = systemBranches();
  const only = (id: string) => new BranchAccess({ read: [id], write: [id] });
  const page = { page: 1, pageSize: 50 };

  it("lists the newest first, with what each one waits for", async () => {
    const { tenantId, centro, drill, sale, voidOf, receive, store } = await setUp();
    const at = (day: string) => ({ issuedAt: `2026-12-${day}T15:00:00.000Z` });
    const line = { productId: drill, quantity: 1, unitPrice: 100 };
    const settled = sale([line], { ...at("01"), number: 1 });
    const typed = sale([line, { quantity: 1, unitPrice: 100 }], { ...at("02"), number: 2 });
    const waiting = sale([line], { ...at("03"), ...store("store-new"), number: 3 });
    const voided = sale([{ quantity: 1, unitPrice: 100 }], { ...at("04"), number: 4 });
    const early = sale([line], { number: 5 });
    for (const message of [settled, typed, waiting, voided, voidOf(voided), voidOf(early)]) await receive(message);

    const list = async (query: object = {}, branches = everywhere) =>
      (await listRegisterSales(db, tenantId, branches, { ...page, ...query })).sales.map(({ number }) => number);
    expect(await list()).toEqual([5, 4, 3, 2, 1]);
    expect(await list({ status: "waiting" })).toEqual([3]);
    expect(await list({ needsReview: "true" })).toEqual([2]);
    expect(await list({ needsReview: "false" })).toEqual([5, 4, 3, 1]);
    expect(await list({ from: "2026-12-02", to: "2026-12-03" })).toEqual([3, 2]);
    const { series } = settled.data;
    expect(await list({ number: `${series}-2` })).toEqual([2]);
    expect(await list({ number: "ZZ99" })).toEqual([]);
    expect(await list({ branchId: centro })).toEqual([5, 4, 2, 1]);
    // Of no branch yet: only for who reads all of them.
    expect(await list({}, only(centro))).toEqual([5, 4, 2, 1]);
    expect((await listRegisterSales(db, tenantId, everywhere, { page: 2, pageSize: 2 })).sales).toMatchObject([
      { number: 3, status: "waiting", waitingReason: "no_branch", branchId: null, total: "1.00" },
      { number: 2, status: "to_invoice", waitingReason: null, branchId: centro, needsReview: true },
    ]);
  });

  it("puts the void sales of a store in its branch when it is linked", async () => {
    const { tenantId, norte, drill, sale, voidOf, receive, movements, change, store } = await setUp();
    const line = { productId: drill, quantity: 1, unitPrice: 100 };
    const voided = sale([line], { ...store("store-new"), number: 1 });
    const early = sale([line], { ...store("store-new"), number: 2 });
    for (const message of [voided, voidOf(voided), voidOf(early)]) await receive(message);
    const seen = async () => (await listRegisterSales(db, tenantId, only(norte), page)).sales;
    expect(await seen()).toEqual([]);
    await change(norte, { storeId: "store-new" });
    await settleWaitingSales(db, tenantId);
    expect((await seen()).map(({ number, status }) => [number, status])).toEqual([
      [2, "awaiting_sale"],
      [1, "voided"],
    ]);
    await receive(early);
    expect((await seen()).map(({ status }) => status)).toEqual(["voided", "voided"]);
    expect(await movements()).toEqual([]);
  });

  it("gives a sale whole, as TicketYa sent it", async () => {
    const { tenantId, centro, norte, drill, sale, voidOf, receive, saved } = await setUp();
    const customer = { docType: "ruc" as const, docNumber: "20999999991", name: "Cliente S.A.C." };
    const message = sale([{ productId: drill, quantity: 2.5, unitPrice: 1000, discount: 50 }], { customer });
    await receive(message);
    const id = (await saved(message))?.id ?? "";
    expect(await getRegisterSale(db, tenantId, only(centro), id)).toMatchObject({
      customer,
      seller: samples.saleWithoutDocument.data.seller.name,
      items: [{ productId: drill, problem: null, quantity: "2.5000", discount: "0.50", total: "24.50" }],
      payments: [{ kind: "cash", methodName: "Efectivo", amount: "24.50", reference: null }],
      void: null,
    });
    await expect(getRegisterSale(db, tenantId, only(norte), id)).rejects.toMatchObject({ status: 404 });
    await expect(getRegisterSale(db, "other", everywhere, id)).rejects.toMatchObject({ status: 404 });

    const alone = voidOf(sale([{ quantity: 1, unitPrice: 100 }]));
    await receive(alone);
    expect(await getRegisterSale(db, tenantId, everywhere, (await saved(alone))?.id ?? "")).toMatchObject({
      ...{ status: "awaiting_sale", soldAt: null, total: null, seller: null, customer: null, items: [], payments: [] },
      void: { reason: samples.saleVoided.data.reason },
    });
  });

  it("retries a waiting sale once its store has a branch, once even if asked twice", async () => {
    const { as, norte, drill, sale, receive, saved, left, change, actions, store } = await setUp();
    const message = sale([{ productId: drill, quantity: 1, unitPrice: 100 }], store("store-new"));
    await receive(message);
    const id = (await saved(message))?.id ?? "";
    const retry = () => as((w) => retrySale(w, id));
    await expect(retry()).rejects.toMatchObject({ status: 409, message: expect.stringContaining("Tienda") });
    await change(norte, { storeId: "store-new" });
    const results = await Promise.allSettled([retry(), retry()]);
    expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await saved(message)).toMatchObject({ status: "to_invoice", branchId: norte });
    expect(await left(drill)).toBe(-1);
    expect(await actions()).toEqual(["received", "settled"]);
    await expect(as((w) => retrySale(w, randomUUID()))).rejects.toMatchObject({ status: 404 });
  });

  it("hides a waiting sale from who cannot read its branch", async () => {
    const { as, centro, norte, sale, receive, saved, change, store } = await setUp();
    const message = sale([{ quantity: 1, unitPrice: 100 }], store("store-new"));
    await receive(message);
    const id = (await saved(message))?.id ?? "";
    const retry = (branches: BranchAccess) => as((w) => retrySale({ ...w, branches }, id));
    await expect(retry(only(centro))).rejects.toMatchObject({ status: 404 });
    await change(norte, { storeId: "store-new" });
    await expect(retry(only(centro))).rejects.toMatchObject({ status: 404 });
    await expect(retry(new BranchAccess({ read: "all", write: [centro] }))).rejects.toMatchObject({ status: 403 });
    expect(await retry(only(norte))).toMatchObject({ status: "to_invoice", branchId: norte });
  });
});

describe("goods that were counted", () => {
  it("never stops a late sale nor its void, whatever it was waiting for", async () => {
    const { as, centro, drill, sale, voidOf, receive, saved, left, change, store } = await setUp();
    const [there] = await db.select().from(warehouse).where(eq(warehouse.branchId, centro));
    const warehouseId = there?.id ?? "";
    const line = { productId: drill, quantity: 1, unitPrice: 100 };
    const [taken, waiting] = [sale([line]), sale([line], store("store-sur"))];
    await receive(waiting);
    const { id } = await as((w) => startCount(w, { warehouseId, familyId: null, note: null }));
    await as((w) => saveCountLines(w, id, { lines: [{ productId: drill, quantity: "5" }] }));
    // While the count is open, and once it was applied.
    await receive(taken);
    await as((w) => applyCount(w, id));
    expect(await left(drill)).toBe(5);
    const late = sale([line]);
    await receive(late);
    expect(await saved(late)).toMatchObject({ status: "to_invoice" });
    // Both were made before the count: it had already seen the shelf.
    await receive(voidOf(late));
    expect(await saved(late)).toMatchObject({ status: "voided" });
    // It waited for its store, and was voided before leaving the stock.
    await receive(voidOf(waiting));
    await change(centro, { storeId: "store-sur" });
    await settleWaitingSales(db);
    expect(await saved(waiting)).toMatchObject({ status: "voided" });
    // Now, after the count, there is one less.
    await receive(sale([line], { ...store("store-sur"), issuedAt: new Date().toISOString() }));
    expect(await left(drill)).toBe(4);
  });
});
