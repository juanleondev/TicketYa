import { type Database, schema } from "@ticketya/db";
import { newId, type UnlistedItem, type UnlistedItemsQuery, type UnlistedItemsResponse } from "@ticketya/shared";
import { and, asc, count, eq, isNotNull, isNull, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { fail } from "../lib/errors";
import { ITEM_LINKED } from "./erp-messages";

const { domainEvent, product, saleNote, saleNoteItem, user } = schema;

const seller = alias(user, "seller");
const reconciler = alias(user, "reconciler");

function statusCondition(status: UnlistedItemsQuery["status"]): SQL | undefined {
  switch (status) {
    case "pending":
      return isNull(saleNoteItem.reconciledAt);
    case "linked":
      return and(isNotNull(saleNoteItem.reconciledAt), isNotNull(saleNoteItem.reconciledProductId));
    case "confirmed":
      return and(isNotNull(saleNoteItem.reconciledAt), isNull(saleNoteItem.reconciledProductId));
    default:
      return undefined;
  }
}

function selectItems(db: Database) {
  return db
    .select({
      id: saleNoteItem.id,
      saleNoteId: saleNoteItem.saleNoteId,
      series: saleNote.series,
      number: saleNote.number,
      saleNoteStatus: saleNote.status,
      issuedAt: saleNote.issuedAt,
      sellerName: seller.name,
      description: saleNoteItem.description,
      quantity: saleNoteItem.quantity,
      unitPrice: saleNoteItem.unitPrice,
      total: saleNoteItem.total,
      reconciledProductId: saleNoteItem.reconciledProductId,
      reconciledProductName: product.name,
      reconciledByName: reconciler.name,
      reconciledAt: saleNoteItem.reconciledAt,
    })
    .from(saleNoteItem)
    .innerJoin(saleNote, eq(saleNote.id, saleNoteItem.saleNoteId))
    .innerJoin(seller, eq(seller.id, saleNote.sellerId))
    .leftJoin(product, eq(product.id, saleNoteItem.reconciledProductId))
    .leftJoin(reconciler, eq(reconciler.id, saleNoteItem.reconciledBy));
}

type ItemRow = Awaited<ReturnType<typeof selectItems>>[number];

function toUnlistedItem(row: ItemRow): UnlistedItem {
  return {
    ...row,
    issuedAt: row.issuedAt.toISOString(),
    reconciledAt: row.reconciledAt?.toISOString() ?? null,
    status: row.reconciledAt === null ? "pending" : row.reconciledProductId ? "linked" : "confirmed",
  };
}

export async function listUnlistedItems(
  db: Database,
  tenantId: string,
  query: UnlistedItemsQuery,
): Promise<UnlistedItemsResponse> {
  const where = and(
    eq(saleNoteItem.tenantId, tenantId),
    eq(saleNoteItem.isUnlisted, true),
    statusCondition(query.status),
  );
  const [rows, [total]] = await Promise.all([
    selectItems(db)
      .where(where)
      .orderBy(asc(saleNote.issuedAt), asc(saleNoteItem.position))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize),
    db.select({ value: count() }).from(saleNoteItem).where(where),
  ]);
  return { page: query.page, pageSize: query.pageSize, total: total?.value ?? 0, items: rows.map(toUnlistedItem) };
}

/** Links a free-text item to a tenant product, or confirms it as-is with `productId = null`. */
export async function reconcileItem(
  db: Database,
  tenantId: string,
  userId: string,
  itemId: string,
  productId: string | null,
): Promise<UnlistedItem> {
  const item = await db.query.saleNoteItem.findFirst({
    where: and(eq(saleNoteItem.tenantId, tenantId), eq(saleNoteItem.id, itemId), eq(saleNoteItem.isUnlisted, true)),
    columns: { saleNoteId: true },
  });
  if (!item) fail(404, "Ítem no encontrado.");
  if (productId) {
    const found = await db.query.product.findFirst({
      where: and(eq(product.tenantId, tenantId), eq(product.id, productId), isNull(product.deletedAt)),
      columns: { id: true },
    });
    if (!found) fail(404, "Producto no encontrado.");
  }

  const now = Date.now();
  await db.batch([
    db
      .update(saleNoteItem)
      .set({
        reconciledProductId: productId,
        reconciledBy: userId,
        // Always later than the previous one: the ERP keeps the newest link.
        reconciledAt: sql`max(${now}, coalesce(${saleNoteItem.reconciledAt}, 0) + 1)`,
      })
      .where(and(eq(saleNoteItem.tenantId, tenantId), eq(saleNoteItem.id, itemId))),
    // For the ERP, with the link as it is now: the item may be linked again before it is sent.
    db.insert(domainEvent).values({
      id: newId(),
      tenantId,
      type: ITEM_LINKED,
      aggregateId: item.saleNoteId,
      createdAt: new Date(now),
      payload: sql`(select json_object('itemId', id, 'productId', reconciled_product_id, 'linkedAt', reconciled_at)
        from sale_note_item where tenant_id = ${tenantId} and id = ${itemId})`,
    }),
  ]);

  const [row] = await selectItems(db).where(and(eq(saleNoteItem.tenantId, tenantId), eq(saleNoteItem.id, itemId)));
  if (!row) fail(404, "Ítem no encontrado.");
  return toUnlistedItem(row);
}
