import { type Database, schema } from "@ticketya/db";
import { tokenize } from "@ticketya/search";
import type { ElsewhereProduct } from "@ticketya/shared";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { fail } from "../lib/errors";
import type { Bindings } from "../types";
import { listPartners, type Partner } from "./catalog-shares";
import { type LiveEnv, liveProducts } from "./live-search";
import { productEmbeddingText, similarProductIds } from "./semantic";

const { product } = schema;
type ProductRow = typeof product.$inferSelect;

/** Products shown per business. */
const PER_PARTNER = 3;
/** Text matches read before keeping the closest ones. */
const TEXT_CANDIDATES = 30;
/** Share of the words of the product's name that a similar product must have. */
const MIN_NAME_OVERLAP = 0.6;

/** Words that tell products apart: connectors like "de" or "para" do not. */
function nameWords(name: string): Set<string> {
  return new Set(tokenize(name).filter((word) => (word.length > 2 && word !== "para") || /\d/.test(word)));
}

function overlap(words: ReadonlySet<string>, name: string): number {
  if (words.size === 0) return 0;
  const other = nameWords(name);
  return [...words].filter((word) => other.has(word)).length / words.size;
}

/**
 * Same barcode, or the same code plus some word in common: the internal codes
 * of two businesses may collide on unrelated products.
 */
function isSame(origin: ProductRow, row: ProductRow, words: ReadonlySet<string>): boolean {
  if (origin.barcode && row.barcode === origin.barcode) return true;
  const codes = new Set([origin.sku, origin.alias].filter(Boolean));
  return [row.sku, row.alias].some((code) => code && codes.has(code)) && overlap(words, row.name) > 0;
}

const sellable = (tenantId: string) =>
  and(eq(product.tenantId, tenantId), eq(product.active, true), isNull(product.deletedAt));

async function sameCode(db: Database, tenantId: string, origin: ProductRow): Promise<ProductRow[]> {
  const codes = [origin.sku, origin.alias].filter((code) => code !== null);
  const conditions = [
    ...(origin.barcode ? [eq(product.barcode, origin.barcode)] : []),
    ...(codes.length > 0 ? [inArray(product.sku, codes), inArray(product.alias, codes)] : []),
  ];
  if (conditions.length === 0) return [];
  return db
    .select()
    .from(product)
    .where(and(sellable(tenantId), or(...conditions)))
    .limit(10);
}

/** Products that share most words of the name, closest first. */
async function similarText(db: Database, tenantId: string, words: ReadonlySet<string>): Promise<ProductRow[]> {
  if (words.size === 0) return [];
  const query = [...words].map((word) => `"${word.replaceAll('"', '""')}"`).join(" OR ");
  const ids = await db.all<{ id: string }>(sql`
    select p.id as id from product_fts
    join product p on p.rowid = product_fts.rowid
    where product_fts match ${query} and p.tenant_id = ${tenantId} and p.active = 1 and p.deleted_at is null
    order by bm25(product_fts)
    limit ${TEXT_CANDIDATES}`);
  const rows = await productsById(
    db,
    tenantId,
    ids.map((row) => row.id),
  );
  return rows
    .map((row) => ({ row, score: overlap(words, row.name) }))
    .filter(({ score }) => score >= MIN_NAME_OVERLAP)
    .sort((a, b) => b.score - a.score)
    .map(({ row }) => row);
}

async function productsById(db: Database, tenantId: string, ids: string[]): Promise<ProductRow[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select()
    .from(product)
    .where(and(sellable(tenantId), inArray(product.id, ids)));
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

/**
 * The same or similar products in the businesses that agreed to share their
 * catalog with the tenant, with their current sale price and stock when their
 * own system answers. Sold out products are left out.
 */
export async function findElsewhere(
  env: LiveEnv & Pick<Bindings, "AI" | "VECTORIZE">,
  db: Database,
  tenantId: string,
  productId: string,
  waitUntil: (task: Promise<unknown>) => void,
): Promise<ElsewhereProduct[]> {
  const origin = await db.query.product.findFirst({
    where: and(eq(product.tenantId, tenantId), eq(product.id, productId)),
  });
  if (!origin) fail(404, "Producto no encontrado.");
  const partners = await listPartners(db, tenantId);
  if (partners.length === 0) return [];

  const words = nameWords(origin.name);
  const semantic = await similarProductIds(
    env,
    partners.map((partner) => partner.tenantId),
    productEmbeddingText(origin),
    PER_PARTNER * 2,
  );

  async function inPartner(partner: Partner): Promise<ElsewhereProduct[]> {
    const [byCode, byMeaning, byText] = await Promise.all([
      sameCode(db, partner.tenantId, origin as ProductRow),
      productsById(db, partner.tenantId, semantic.get(partner.tenantId) ?? []),
      similarText(db, partner.tenantId, words),
    ]);
    const candidates = new Map<string, { row: ProductRow; match: ElsewhereProduct["match"] }>();
    for (const row of byCode) {
      if (isSame(origin as ProductRow, row, words)) candidates.set(row.id, { row, match: "same" });
    }
    for (const row of [...byMeaning, ...byText]) {
      if (!candidates.has(row.id)) candidates.set(row.id, { row, match: "similar" });
    }
    // Twice as many as shown, since some may be sold out.
    const chosen = [...candidates.values()].slice(0, PER_PARTNER * 2);
    if (chosen.length === 0) return [];

    const live = await liveProducts(
      env,
      db,
      partner.tenantId,
      chosen.map(({ row }) => row.id),
      waitUntil,
    );
    const current = new Map(live.products.map((item) => [item.id, item]));
    return chosen
      .flatMap(({ row, match }): ElsewhereProduct[] => {
        const item = current.get(row.id);
        // Its system answered and no longer has it, or has none left.
        if (live.available && (!item || (item.stock !== null && item.stock <= 0))) return [];
        return [
          {
            businessName: partner.businessName,
            name: item?.name ?? row.name,
            brand: item?.brand ?? row.brand,
            unit: item?.unit ?? row.unit,
            price: item?.price ?? row.price,
            priceUsd: item ? item.priceUsd : row.priceUsd,
            stock: item?.stock ?? null,
            match,
          },
        ];
      })
      .slice(0, PER_PARTNER);
  }

  const found = await Promise.all(
    partners.map((partner) =>
      // One business failing must not hide the others.
      inPartner(partner).catch((error) => {
        console.error("Shared catalog failed", { partner: partner.tenantId, error });
        return [];
      }),
    ),
  );
  return found.flat().sort((a, b) => Number(b.match === "same") - Number(a.match === "same"));
}
