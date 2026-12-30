import { randomUUID } from "node:crypto";
import { schema } from "@ticketya/erp-db";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { systemBranches } from "../src/lib/branch-access";
import { issueRequestedDocuments } from "../src/services/register-sale-documents";
import { getRegisterSale, listRegisterSales } from "../src/services/register-sale-reads";
import { settleWaitingSales } from "../src/services/register-sales";
import { readSalesDocument } from "../src/services/sales-documents";
import { applyCount, saveCountLines, startCount } from "../src/services/stock-counts";
import { useDb } from "./helpers";
import { type NoteMessage, setUpSales } from "./register-sale-data";

const { registerSaleLink } = schema;
const db = useDb();
const line = { quantity: 2, unitPrice: 1000, description: "Taladro usado" };

async function setUp() {
  const base = await setUpSales(db);
  const { tenantId, saved, movements } = base;
  const detail = async (message: NoteMessage) =>
    getRegisterSale(db, tenantId, systemBranches(), (await saved(message))?.id ?? "");
  const toReview = async () =>
    (await listRegisterSales(db, tenantId, systemBranches(), { page: 1, pageSize: 50, needsReview: "true" })).total;
  const quantities = async () => (await movements()).map(({ quantity }) => Number(quantity));
  return { ...base, detail, toReview, quantities };
}

describe("linking a free-text line later", () => {
  it("takes the stock of the product, from the branch and on the day of the sale", async () => {
    const { norte, drill, sale, linkOf, receive, saved, movements, left, detail, toReview, store, actions } =
      await setUp();
    const message = sale([line], store("store-norte"));
    await receive(message);
    expect([await toReview(), await left(drill)]).toEqual([1, 0]);
    const link = linkOf(message, 0, drill);
    for (let n = 0; n < 5; n++) await receive(link);
    const [movement, ...rest] = await movements();
    expect(rest).toEqual([]);
    expect(movement).toMatchObject({ productId: drill, quantity: "-2.0000", sourceType: "sale_note" });
    expect(movement?.occurredAt).toEqual((await saved(message))?.soldAt);
    expect(await saved(message)).toMatchObject({ status: "to_invoice", branchId: norte });
    expect((await detail(message)).items).toMatchObject([
      { productId: drill, problem: null, description: line.description },
    ]);
    expect(await toReview()).toBe(0);
    expect(await actions()).toEqual(["received", "item_linked"]);
  });

  it("changing or removing it gives the first product back; the newest link counts, whatever the order", async () => {
    const { drill, cable, sale, linkOf, receive, left, quantities, detail } = await setUp();
    const message = sale([line]);
    await receive(message);
    await receive(linkOf(message, 0, drill, 1));
    await receive(linkOf(message, 0, cable, 3));
    expect([await left(drill), await left(cable)]).toEqual([0, -2]);
    // It was made before the one that is applied.
    await receive(linkOf(message, 0, drill, 2));
    expect([await left(drill), await left(cable)]).toEqual([0, -2]);
    // The same product again moves nothing.
    await receive(linkOf(message, 0, cable, 4));
    // Out, back, and out with the other product.
    expect((await quantities()).sort()).toEqual([-2, -2, 2]);
    await receive(linkOf(message, 0, null, 5));
    expect([await left(drill), await left(cable)]).toEqual([0, 0]);
    expect((await detail(message)).items).toMatchObject([{ productId: null, problem: null }]);
    await receive(linkOf(message, 0, drill, 6));
    expect([await left(drill), await left(cable)]).toEqual([-2, 0]);
  });

  it("correcting a link does not add to what was counted since then", async () => {
    const { as, centro, drill, cable, sale, linkOf, receive, left } = await setUp();
    const [there] = await db.select().from(schema.warehouse).where(eq(schema.warehouse.branchId, centro));
    const message = sale([line]);
    await receive(message);
    await receive(linkOf(message, 0, drill, 1));
    const { id } = await as((w) => startCount(w, { warehouseId: there?.id ?? "", familyId: null, note: null }));
    await as((w) => saveCountLines(w, id, { lines: [{ productId: drill, quantity: "5" }] }));
    await as((w) => applyCount(w, id));
    await receive(linkOf(message, 0, cable, 2));
    expect([await left(drill), await left(cable)]).toEqual([5, -2]);
  });

  it("takes it from the warehouse of the sale, also when the main one of the branch is another now", async () => {
    const { tenantId, centro, drill, cable, sale, linkOf, receive, movements } = await setUp();
    const { warehouse } = schema;
    const message = sale([line, { productId: cable, quantity: 1, unitPrice: 100 }]);
    await receive(message);
    const [sold] = await movements();
    await db.update(warehouse).set({ isDefault: false }).where(eq(warehouse.branchId, centro));
    await db.insert(warehouse).values({ tenantId, branchId: centro, name: "Depósito", isDefault: true });
    await receive(linkOf(message, 0, drill));
    expect((await movements())[1]).toMatchObject({ productId: drill, warehouseId: sold?.warehouseId });
  });

  it("links of the same line at once, in any order, end in the newest", async () => {
    const { drill, cable, sale, linkOf, receive, left } = await setUp();
    const message = sale([line]);
    await receive(message);
    const links = Array.from({ length: 10 }, (_, n) => linkOf(message, 0, n % 2 ? cable : drill, n));
    await Promise.all(links.reverse().map(receive));
    expect([await left(drill), await left(cable)]).toEqual([0, -2]);
  });

  it("one that comes before its sale, or with it, is applied when the sale comes", async () => {
    const { drill, sale, linkOf, receive, left, detail } = await setUp();
    const early = sale([line]);
    await receive(linkOf(early, 0, drill));
    expect(await left(drill)).toBe(0);
    await receive(early);
    expect(await left(drill)).toBe(-2);
    expect((await detail(early)).items).toMatchObject([{ productId: drill, problem: null }]);

    const messages = Array.from({ length: 10 }, () => sale([line]));
    await Promise.all(messages.flatMap((message) => [receive(message), receive(linkOf(message, 0, drill))]));
    expect(await left(drill)).toBe(-22);
  });

  it("one of a waiting sale takes its stock with the rest of the sale", async () => {
    const { tenantId, norte, drill, sale, linkOf, receive, left, change, store } = await setUp();
    const message = sale([line], store("store-new"));
    await receive(message);
    await receive(linkOf(message, 0, drill));
    expect(await left(drill)).toBe(0);
    await change(norte, { storeId: "store-new" });
    await settleWaitingSales(db, tenantId);
    expect(await left(drill)).toBe(-2);
  });

  it("voiding the sale gives its goods back too, and a link that comes later moves nothing", async () => {
    const { drill, cable, sale, voidOf, linkOf, receive, left, quantities } = await setUp();
    const message = sale([line, { productId: cable, quantity: 1, unitPrice: 100 }]);
    await receive(message);
    await receive(linkOf(message, 0, drill, 1));
    await receive(voidOf(message));
    expect([await left(drill), await left(cable)]).toEqual([0, 0]);
    const before = await quantities();
    await receive(linkOf(message, 0, cable, 2));
    expect(await quantities()).toEqual(before);
  });

  it("never moves the stock of a line that was sold as a product, nor of one that does not exist", async () => {
    const { drill, cable, cut, sale, linkOf, receive, quantities } = await setUp();
    const message = sale([{ productId: cable, quantity: 1, unitPrice: 100 }, line]);
    await receive(message);
    await receive(linkOf(message, 0, drill));
    const lost = linkOf(message, 1, drill);
    await receive({ ...lost, data: { ...lost.data, itemId: randomUUID() } } as typeof lost);
    // A service has no stock.
    await receive(linkOf(message, 1, cut));
    expect(await quantities()).toEqual([-1]);
  });

  it("keeps in review what was linked to a product that the ERP does not have", async () => {
    const { tenantId, sale, linkOf, receive, toReview, detail, quantities } = await setUp();
    const message = sale([line]);
    await receive(message);
    await receive(linkOf(message, 0, randomUUID()));
    expect((await detail(message)).items).toMatchObject([{ productId: null, problem: "unknown_product" }]);
    expect([await toReview(), await quantities()]).toEqual([1, []]);
    expect(await db.$count(registerSaleLink, eq(registerSaleLink.tenantId, tenantId))).toBe(1);
  });

  it("before the document it goes in it; after, the document stays as it was", async () => {
    const { tenantId, drill, sale, linkOf, receive, saved, left } = await setUp();
    const [first, second] = [
      sale([line], { requestedDocument: "boleta" }),
      sale([line], { requestedDocument: "boleta" }),
    ];
    for (const message of [first, second]) await receive(message);
    await receive(linkOf(first, 0, drill));
    await issueRequestedDocuments(db, { tenantId });
    await receive(linkOf(second, 0, drill));
    const lineOf = async (message: NoteMessage) =>
      (await readSalesDocument(db, tenantId, systemBranches(), (await saved(message))?.documentId ?? "")).lines[0];
    expect(await lineOf(first)).toMatchObject({ productId: drill, description: line.description, total: "20.00" });
    expect(await lineOf(second)).toMatchObject({ productId: null, total: "20.00" });
    expect(await left(drill)).toBe(-4);
  });
});
