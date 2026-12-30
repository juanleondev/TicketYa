import type { Message, SaleIssuedV1, SaleVoidedV1 } from "@ticketya/contracts";
import { type Database, schema } from "@ticketya/erp-db";
import { centsToAmount, toQuantity, toUnitPrice } from "@ticketya/erp-db/decimal";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { type AuditEntry, recordAudit } from "../lib/audit";
import { systemBranches } from "../lib/branch-access";
import { describeError, fail } from "../lib/errors";
import { inTransaction } from "../lib/transaction";
import type { Write } from "../lib/write";
import { isServiceUnit } from "../schemas/product-catalogs";
import type { RegisterSale } from "../schemas/register-sales";
import { holdActiveBranch } from "./branches";
import { holdProducts } from "./products";
import { getRegisterSale, SALE_NOT_FOUND } from "./register-sale-reads";
import { defaultWarehouse } from "./sales-documents";
import { moveStock, reverseStock } from "./stock";

const { branch, product, registerSale, registerSaleItem, salesDocument, ticketyaMessage } = schema;
export type Sale = typeof registerSale.$inferSelect;
type Item = typeof registerSaleItem.$inferSelect;
/** The `w` of a write, also of one made by the system. */
export type Hold = Omit<Write, "userId"> & { userId: string | null };

export type SaleMessage = Message<"sale_note.issued" | "sale_note.voided">;
export const isSaleMessage = (message: Message): message is SaleMessage =>
  message.type === "sale_note.issued" || message.type === "sale_note.voided";

export function asSystem<T>(db: Database, tenantId: string, run: (hold: Hold) => Promise<T>): Promise<T> {
  return inTransaction(db, (tx) => {
    const audit = (entry: AuditEntry) => recordAudit(tx, { tenantId, userId: null }, entry);
    return run({ tx, tenantId, userId: null, branches: systemBranches(), audit });
  });
}

/**
 * Saves a message of TicketYa and applies it, both or neither. One that was already saved does nothing,
 * so it can come any number of times and in any order. Confirm it only after this returns.
 */
export async function receiveSaleMessage(db: Database, message: SaleMessage): Promise<void> {
  const { id: messageId, type, version, tenantId, occurredAt, data } = message;
  await asSystem(db, tenantId, async (hold) => {
    const [saved] = await hold.tx
      .insert(ticketyaMessage)
      .values({
        tenantId,
        messageId,
        type,
        version,
        saleNoteId: data.saleNoteId,
        occurredAt: new Date(occurredAt),
        data,
      })
      .onConflictDoNothing()
      .returning({ id: ticketyaMessage.id });
    if (!saved) return;
    if (type === "sale_note.issued") await addSale(hold, data as SaleIssuedV1);
    else await voidSale(hold, data as SaleVoidedV1);
  });
}

const identityOf = ({ saleNoteId, series, number, store }: SaleIssuedV1 | SaleVoidedV1) => ({
  saleNoteId,
  series,
  number,
  storeId: store.id,
  storeName: store.name,
});

/**
 * Adds the row of the sale, or locks the one it has. A sale and its void may arrive at once: the second one
 * waits here for the first, and sees what it did.
 */
async function addOrLock({ tx, tenantId }: Hold, values: Omit<typeof registerSale.$inferInsert, "tenantId">) {
  const [added] = await tx
    .insert(registerSale)
    .values({ ...values, tenantId })
    .onConflictDoNothing()
    .returning();
  if (added) return { sale: added, isNew: true };
  const [sale] = await tx
    .select()
    .from(registerSale)
    .where(and(eq(registerSale.tenantId, tenantId), eq(registerSale.saleNoteId, values.saleNoteId)))
    .for("no key update");
  if (!sale) throw new Error("The sale was neither added nor found");
  return { sale, isNew: false };
}

export async function changeSale(
  { tx, tenantId }: Hold,
  sale: Sale,
  values: Partial<typeof registerSale.$inferInsert>,
) {
  const [after] = await tx
    .update(registerSale)
    .set(values)
    .where(and(eq(registerSale.tenantId, tenantId), eq(registerSale.id, sale.id)))
    .returning();
  if (!after) throw new Error("The sale was not updated");
  return after;
}

async function addSale(hold: Hold, data: SaleIssuedV1): Promise<void> {
  const arrived = {
    ...identityOf(data),
    soldAt: new Date(data.issuedAt),
    total: centsToAmount(data.total),
    discount: centsToAmount(data.discount),
    pricesIncludeIgv: data.pricesIncludeIgv,
    requestedDocument: data.requestedDocument,
  };
  const { sale, isNew } = await addOrLock(hold, { ...arrived, status: "waiting", waitingReason: "no_branch" });
  const entry = { entity: "register_sale", entityId: sale.id };
  if (!isNew) {
    // Another message with the same sale. The first one counts; this one stays in the ledger.
    if (sale.status !== "awaiting_sale") {
      console.error("A register sale came again in another message", { tenantId: hold.tenantId, saleId: sale.id });
      return;
    }
    // Its void came first: the goods left and came back, so no stock moves.
    await addItems(hold, sale, data);
    const branchId = sale.branchId ?? (await findBranch(hold, sale.storeId));
    const after = await changeSale(hold, sale, { ...arrived, branchId, status: "voided" });
    await hold.audit({ ...entry, action: "register_sale.received", before: sale, after });
    return;
  }
  const items = await addItems(hold, sale, data);
  await hold.audit({ ...entry, action: "register_sale.received", after: await takeStock(hold, sale, items) });
}

async function addItems({ tx, tenantId }: Hold, sale: Sale, data: SaleIssuedV1): Promise<Item[]> {
  const wanted = data.items.flatMap(({ productId }) => productId ?? []);
  const known = new Set(
    wanted.length === 0
      ? []
      : (
          await tx
            .select({ id: product.id })
            .from(product)
            // Deleted ones too: it was sold.
            .where(and(eq(product.tenantId, tenantId), inArray(product.id, wanted)))
        ).map(({ id }) => id),
  );
  return tx
    .insert(registerSaleItem)
    .values(
      data.items.map((item, index) => {
        const productId = item.productId?.toLowerCase() ?? null;
        const isKnown = productId !== null && known.has(productId);
        const problem = { erp: "unknown_product", free_text: "free_text", other: "other_catalog" } as const;
        return {
          tenantId,
          registerSaleId: sale.id,
          itemId: item.id,
          position: index + 1,
          productId: isKnown ? productId : null,
          problem: isKnown ? null : problem[item.source],
          description: item.description,
          quantity: toQuantity(String(item.quantity)),
          unitPrice: toUnitPrice(centsToAmount(item.unitPrice)),
          discount: centsToAmount(item.discount),
          total: centsToAmount(item.total),
        };
      }),
    )
    .returning();
}

/** The branch of a TicketYa store, also when it is closed: the goods left from there. */
async function findBranch({ tx, tenantId }: Hold, storeId: string): Promise<string | null> {
  const [row] = await tx
    .select({ id: branch.id })
    .from(branch)
    .where(and(eq(branch.tenantId, tenantId), eq(branch.storeId, storeId), isNull(branch.deletedAt)));
  return row?.id ?? null;
}

/** The clock of a register can be ahead. */
export const notInTheFuture = (date: Date) => new Date(Math.min(date.getTime(), Date.now()));

/** Takes the goods of a locked sale from its branch. Without one, the sale stays as it was: waiting. */
async function takeStock(hold: Hold, sale: Sale, items: Item[]): Promise<Sale> {
  const { tx, tenantId } = hold;
  const branchId = await findBranch(hold, sale.storeId);
  if (!branchId) return sale;
  const ids = items.flatMap(({ productId }) => productId ?? []);
  const products = await holdProducts(tx, tenantId, ids, { includeInactive: true });
  await holdActiveBranch(hold, branchId, { includeInactive: true });
  const warehouseId = await defaultWarehouse(hold, branchId);
  const lines = items.flatMap(({ productId, itemId, quantity }) => {
    const held = productId && products.get(productId);
    if (!held || isServiceUnit(held.unit.sunatCode)) return [];
    return [{ line: itemId, productId: held.id, warehouseId, reason: "sale" as const, quantity }];
  });
  const occurredAt = notInTheFuture(sale.soldAt ?? new Date());
  await moveStock(hold, { type: "sale_note", id: sale.saleNoteId, occurredAt }, lines, { alreadyHappened: true });
  return changeSale(hold, sale, { status: "to_invoice", waitingReason: null, branchId });
}

/** Whether a document has no value any more, and never will: there is nothing left to void at SUNAT. */
async function isOver({ tx, tenantId }: Hold, documentId: string): Promise<boolean> {
  const [row] = await tx
    .select({ status: salesDocument.status })
    .from(salesDocument)
    .where(and(eq(salesDocument.tenantId, tenantId), eq(salesDocument.id, documentId)))
    .for("share");
  // Not `superseded`: the one that took its place is valid.
  return row !== undefined && ["rejected", "expired", "cancelled", "voided"].includes(row.status);
}

async function voidSale(hold: Hold, data: SaleVoidedV1): Promise<void> {
  const voided = {
    voidedAt: new Date(data.voidedAt),
    voidReason: data.reason,
    voidedBy: data.voidedBy?.name ?? null,
  };
  const { sale, isNew } = await addOrLock(hold, {
    ...identityOf(data),
    ...voided,
    status: "awaiting_sale",
    branchId: await findBranch(hold, data.store.id),
  });
  const entry = { action: "register_sale.voided", entity: "register_sale", entityId: sale.id };
  if (isNew) {
    await hold.audit({ ...entry, after: sale });
    return;
  }
  // Two people can void the same sale at once: the first one counts.
  if (sale.voidedAt) return;
  // With a valid document the void has to go through SUNAT first. Until then the goods are still out.
  if (sale.documentId && !(await isOver(hold, sale.documentId))) {
    const after = await changeSale(hold, sale, { ...voided, status: "void_pending" });
    await hold.audit({ ...entry, action: "register_sale.void_requested", before: sale, after });
    return;
  }
  // Moves nothing when the sale was still waiting: its goods never left the stock.
  const occurredAt = notInTheFuture(voided.voidedAt);
  await reverseStock(hold, { type: "sale_note", id: sale.saleNoteId, occurredAt });
  const branchId = sale.branchId ?? (await findBranch(hold, sale.storeId));
  const after = await changeSale(hold, sale, {
    ...voided,
    branchId,
    status: "voided",
    waitingReason: null,
    documentProblem: null,
    documentProblemDetail: null,
  });
  await hold.audit({ ...entry, before: sale, after });
}

/**
 * Takes the stock of the sales whose store was linked to a branch since they came: of one business when it links a
 * store, and of all in the scheduled run. One that fails stops no other. The void ones only get their branch, to be
 * seen in it.
 */
export async function settleWaitingSales(db: Database, tenantId?: string): Promise<void> {
  const ofTenant = tenantId ? eq(registerSale.tenantId, tenantId) : undefined;
  await db
    .update(registerSale)
    .set({ branchId: branch.id })
    .from(branch)
    .where(
      and(
        eq(branch.tenantId, registerSale.tenantId),
        eq(branch.storeId, registerSale.storeId),
        isNull(branch.deletedAt),
        isNull(registerSale.branchId),
        inArray(registerSale.status, ["awaiting_sale", "voided"]),
        ofTenant,
      ),
    );
  const ready = await db
    .select({ id: registerSale.id, tenantId: registerSale.tenantId })
    .from(registerSale)
    .innerJoin(
      branch,
      and(
        eq(branch.tenantId, registerSale.tenantId),
        eq(branch.storeId, registerSale.storeId),
        isNull(branch.deletedAt),
      ),
    )
    .where(and(eq(registerSale.status, "waiting"), ofTenant))
    .orderBy(asc(registerSale.soldAt), asc(registerSale.id));
  let failed = 0;
  for (const sale of ready) {
    try {
      await asSystem(db, sale.tenantId, (hold) => settle(hold, sale.id));
    } catch (error) {
      failed++;
      console.error(`Register sale ${sale.id} could not take its stock: ${describeError(error)}`);
    }
  }
  if (failed > 0) throw new Error(`${failed} register sales could not take their stock`);
}

export async function lockSale({ tx, tenantId }: Hold, id: string): Promise<Sale | undefined> {
  const [sale] = await tx
    .select()
    .from(registerSale)
    .where(and(eq(registerSale.tenantId, tenantId), eq(registerSale.id, id)))
    .for("no key update");
  return sale;
}

/** Someone tries a waiting sale again, without waiting for the scheduled run. */
export async function retrySale(w: Write, id: string): Promise<RegisterSale> {
  const sale = await lockSale(w, id);
  if (!sale) fail(404, SALE_NOT_FOUND);
  // It is of no branch yet, so only who works in all of them can touch it.
  const branchId = sale.branchId ?? (await findBranch(w, sale.storeId));
  if (branchId) w.branches.assertCanWrite(branchId, SALE_NOT_FOUND);
  else if (w.branches.scope.read !== "all") fail(404, SALE_NOT_FOUND);
  if (sale.status !== "waiting") fail(409, "Esta venta no está en espera.");
  // `settle` looks for the branch again: its store may be unlinked meanwhile.
  if (!branchId || !(await settle(w, id))) {
    fail(
      409,
      `La tienda "${sale.storeName}" no está enlazada a ninguna sucursal. Enlázala y la venta se registra sola.`,
    );
  }
  return getRegisterSale(w.tx, w.tenantId, w.branches, id);
}

/** Whether it took the stock of a sale that was waiting. */
async function settle(hold: Hold, id: string): Promise<boolean> {
  const { tx, tenantId } = hold;
  const sale = await lockSale(hold, id);
  // Voided or settled meanwhile.
  if (sale?.status !== "waiting") return false;
  const items = await tx
    .select()
    .from(registerSaleItem)
    .where(and(eq(registerSaleItem.tenantId, tenantId), eq(registerSaleItem.registerSaleId, id)))
    .orderBy(asc(registerSaleItem.position));
  const after = await takeStock(hold, sale, items);
  if (after.status === "waiting") return false;
  await hold.audit({ action: "register_sale.settled", entity: "register_sale", entityId: id, before: sale, after });
  return true;
}
