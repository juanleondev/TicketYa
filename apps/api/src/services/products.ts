import { type Database, schema } from "@ticketya/db";
import { expandQuery } from "@ticketya/search";
import type { AdminProduct, ProductSearchQuery, ProductSearchResponse } from "@ticketya/shared";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Bindings } from "../types";
import { isSemanticAvailable, semanticSearch } from "./semantic";

const { product, synonym } = schema;

type ProductRow = typeof product.$inferSelect;

function toAdminProduct(row: ProductRow, match: AdminProduct["match"]): AdminProduct {
  return {
    id: row.id,
    externalId: row.externalId,
    connectorId: row.connectorId,
    sku: row.sku,
    barcode: row.barcode,
    name: row.name,
    brand: row.brand,
    category: row.category,
    unit: row.unit,
    price: row.price,
    active: row.active,
    embeddingStatus: row.embeddingStatus,
    updatedAt: row.updatedAt.toISOString(),
    match,
  };
}

export async function listSynonyms(db: Database, tenantId: string): Promise<string[][]> {
  const rows = await db.select({ terms: synonym.terms }).from(synonym).where(eq(synonym.tenantId, tenantId));
  return rows.map((row) => row.terms);
}

/**
 * FTS5 MATCH expression: one prefix term per normalized query token, synonyms
 * OR-ed within a token and tokens AND-ed. Null when nothing is searchable.
 */
export function buildFtsQuery(q: string, synonyms: string[][]): string | null {
  const groups = expandQuery(q, synonyms);
  if (groups.length === 0) return null;
  return groups
    .map((alternatives) => `(${alternatives.map((term) => `"${term.replaceAll('"', '""')}"*`).join(" OR ")})`)
    .join(" AND ");
}

async function productsByIds(db: Database, tenantId: string, ids: string[]): Promise<ProductRow[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select()
    .from(product)
    .where(and(eq(product.tenantId, tenantId), inArray(product.id, ids), isNull(product.deletedAt)));
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

/** Admin catalog search: FTS5 text matches first, then semantic-only matches. */
export async function searchProducts(
  env: Pick<Bindings, "AI" | "VECTORIZE">,
  db: Database,
  tenantId: string,
  query: ProductSearchQuery,
): Promise<ProductSearchResponse> {
  const semanticAvailable = isSemanticAvailable(env);
  if (!query.q) {
    const rows = await db
      .select()
      .from(product)
      .where(and(eq(product.tenantId, tenantId), isNull(product.deletedAt)))
      .orderBy(asc(product.name))
      .limit(query.limit);
    return { products: rows.map((row) => toAdminProduct(row, null)), semanticAvailable };
  }

  const ftsQuery = buildFtsQuery(query.q, await listSynonyms(db, tenantId));
  const textIds = ftsQuery
    ? (
        await db.all<{ id: string }>(sql`
          select p.id as id from product_fts
          join product p on p.rowid = product_fts.rowid
          where product_fts match ${ftsQuery} and p.tenant_id = ${tenantId} and p.deleted_at is null
          order by bm25(product_fts)
          limit ${query.limit}`)
      ).map((row) => row.id)
    : [];
  const textRows = await productsByIds(db, tenantId, textIds);

  const seen = new Set(textIds);
  const semantic = await semanticSearch(env, db, tenantId, query.q);
  const semanticRows = await productsByIds(
    db,
    tenantId,
    semantic.productIds.filter((id) => !seen.has(id)),
  );

  return {
    products: [
      ...textRows.map((row) => toAdminProduct(row, "text")),
      ...semanticRows.map((row) => toAdminProduct(row, "semantic")),
    ],
    semanticAvailable,
  };
}
