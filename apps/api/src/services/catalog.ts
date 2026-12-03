import { type Database, schema } from "@ticketya/db";
import { buildSearchText } from "@ticketya/search";
import type { ProductInput, SyncPullQuery, SyncPullResponse } from "@ticketya/shared";
import { and, asc, eq, gt, sql } from "drizzle-orm";

const { product, tenantSequence } = schema;

export async function pullProducts(db: Database, tenantId: string, query: SyncPullQuery): Promise<SyncPullResponse> {
  const rows = await db
    .select()
    .from(product)
    .where(and(eq(product.tenantId, tenantId), gt(product.version, query.cursor)))
    .orderBy(asc(product.version))
    .limit(query.limit + 1);

  const page = rows.slice(0, query.limit);
  return {
    products: page.map((row) => ({
      id: row.id,
      externalId: row.externalId,
      sku: row.sku,
      barcode: row.barcode,
      name: row.name,
      brand: row.brand,
      category: row.category,
      unit: row.unit,
      price: row.price,
      active: row.active,
      deleted: row.deletedAt !== null,
      version: row.version,
    })),
    cursor: page.at(-1)?.version ?? query.cursor,
    hasMore: rows.length > query.limit,
  };
}

/**
 * Reserves `count` consecutive values of a per-tenant counter and returns the
 * first one. Product versions must be unique so pull pagination never skips rows.
 */
async function reserveSequence(db: Database, tenantId: string, name: string, count: number): Promise<number> {
  const [row] = await db
    .insert(tenantSequence)
    .values({ tenantId, name, value: count })
    .onConflictDoUpdate({
      target: [tenantSequence.tenantId, tenantSequence.name],
      set: { value: sql`${tenantSequence.value} + ${count}` },
    })
    .returning({ value: tenantSequence.value });
  if (!row) throw new Error(`Could not reserve sequence ${name}`);
  return row.value - count + 1;
}

export async function upsertProducts(
  db: Database,
  tenantId: string,
  connectorId: string,
  runId: string,
  products: ProductInput[],
): Promise<number> {
  if (products.length === 0) return 0;
  const firstVersion = await reserveSequence(db, tenantId, "product_version", products.length);
  const now = new Date();

  // One statement per row: D1 caps bound parameters per query at 100.
  const statements = products.map((input, i) => {
    const values = {
      sku: input.sku ?? null,
      barcode: input.barcode ?? null,
      name: input.name,
      description: input.description ?? null,
      brand: input.brand ?? null,
      category: input.category ?? null,
      unit: input.unit ?? null,
      price: input.price,
      active: input.active,
      searchText: buildSearchText(input),
      embeddingStatus: "pending" as const,
      sourceUpdatedAt: input.sourceUpdatedAt ? new Date(input.sourceUpdatedAt) : null,
      lastSeenRunId: runId,
      version: firstVersion + i,
      updatedAt: now,
      deletedAt: null,
    };
    return db
      .insert(product)
      .values({ id: crypto.randomUUID(), tenantId, connectorId, externalId: input.externalId, ...values })
      .onConflictDoUpdate({ target: [product.tenantId, product.connectorId, product.externalId], set: values });
  });

  const [first, ...rest] = statements;
  if (first) await db.batch([first, ...rest]);
  return statements.length;
}
