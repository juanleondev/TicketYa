import { randomUUID } from "node:crypto";
import type { SaleIssuedV1 } from "@ticketya/contracts";
import { parseMessage } from "@ticketya/contracts";
import { samples } from "@ticketya/contracts/samples";
import { type Database, schema } from "@ticketya/erp-db";
import { and, asc, eq } from "drizzle-orm";
import { createBranch, updateBranch } from "../src/services/branches";
import { addInitialIgvRate } from "../src/services/igv-rates";
import { units } from "../src/services/product-catalogs";
import { createProduct, deleteProduct } from "../src/services/products";
import { receiveSaleMessage, type SaleMessage } from "../src/services/register-sales";
import { createTenant, writeAs } from "./helpers";

const { auditLog, registerSale, registerSaleItem, stockBalance, stockMovement } = schema;

type Item = Partial<SaleIssuedV1["items"][number]> & Pick<SaleIssuedV1["items"][number], "quantity" | "unitPrice">;

/** A sale or its void. */
export type NoteMessage = Exclude<SaleMessage, { type: "sale_note.item_linked" }>;

/** A business with two branches, each linked to a store, and two products. */
export async function setUpSales(db: Database) {
  const { tenantId } = await createTenant(db);
  const as = <T>(run: Parameters<typeof writeAs<T>>[2]) => writeAs(db, tenantId, run);
  const addBranch = async (name: string, establishmentCode: string, storeId: string) =>
    (await as((w) => createBranch(w, { name, establishmentCode, storeId }))).id;
  await as(addInitialIgvRate);
  const centro = await addBranch("Centro", "0000", "store-centro");
  const norte = await addBranch("Norte", "0001", "store-norte");
  const unit = await as((w) => units.create(w, { name: "Unidad", sunatCode: "NIU" }));
  const service = await as((w) => units.create(w, { name: "Servicio", sunatCode: "ZZ" }));
  const add = async (name: string, unitId = unit.id) =>
    (await as((w) => createProduct(w, ["owner"], { name, unitId }))).id;
  const [drill, cable, cut] = [await add("Taladro"), await add("Cable"), await add("Corte", service.id)];

  const sale = (items: Item[], more: Partial<SaleIssuedV1> = {}): NoteMessage => {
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
    return parseMessage({ ...samples.saleWithoutDocument, id: randomUUID(), tenantId, data }) as NoteMessage;
  };
  const voidOf = ({ data }: NoteMessage): NoteMessage => {
    const { saleNoteId, series, number, store } = data;
    const change = { saleNoteId, series, number, store };
    return parseMessage({
      ...samples.saleVoided,
      id: randomUUID(),
      tenantId,
      data: { ...samples.saleVoided.data, ...change },
    }) as NoteMessage;
  };
  /** Links a line, by its index. Without a product, it says that it has none. `minute` is when. */
  const linkOf = ({ data }: NoteMessage, index: number, productId: string | null, minute = 0): SaleMessage => {
    if (!("items" in data)) throw new Error("Not a sale");
    const { saleNoteId, store, items } = data;
    const linkedAt = new Date(Date.UTC(2026, 11, 20, 10, minute)).toISOString();
    const link = {
      saleNoteId,
      store,
      itemId: items[index]?.id,
      source: productId ? "erp" : "none",
      productId,
      linkedAt,
    };
    return parseMessage({ ...samples.itemLinked, id: randomUUID(), tenantId, data: link }) as SaleMessage;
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
    ...{ tenantId, as, centro, norte, drill, cable, cut, sale, voidOf, linkOf, receive },
    ...{ saved, itemsOf, movements, left, actions, drop, change, store },
  };
}
