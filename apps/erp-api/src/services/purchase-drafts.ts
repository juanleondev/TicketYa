import { schema, type Transaction } from "@ticketya/erp-db";
import { and, eq, isNull, ne, type SQL } from "drizzle-orm";

const { purchase, purchaseLine } = schema;

/** Whether something is used by a purchase of any branch, given as a condition. Apart from `purchases.ts`, which needs both. */
async function find(tx: Transaction, tenantId: string, status: SQL, using: SQL): Promise<boolean> {
  const rows = await tx
    .select({ id: purchase.id })
    .from(purchase)
    .leftJoin(
      purchaseLine,
      and(
        eq(purchaseLine.tenantId, purchase.tenantId),
        eq(purchaseLine.purchaseId, purchase.id),
        isNull(purchaseLine.deletedAt),
      ),
    )
    .where(and(eq(purchase.tenantId, tenantId), status, isNull(purchase.deletedAt), using))
    .limit(1);
  return rows.length > 0;
}

/** What a draft uses cannot be deleted meanwhile, but it can still be corrected. */
export const inDraft = (tx: Transaction, tenantId: string, using: SQL) =>
  find(tx, tenantId, eq(purchase.status, "draft"), using);

/** Registered purchases, and the ones that were void later. */
export const wasPurchased = (tx: Transaction, tenantId: string, using: SQL) =>
  find(tx, tenantId, ne(purchase.status, "draft"), using);
