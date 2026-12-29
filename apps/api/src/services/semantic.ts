import { type Database, schema } from "@ticketya/db";
import type { SemanticSearchResult } from "@ticketya/shared";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { chunk } from "../lib/chunk";
import type { Bindings } from "../types";

const { product } = schema;

/** Multilingual embeddings, 1024 dimensions (the Vectorize index uses cosine). */
export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
/** Texts per Workers AI call. */
const EMBED_BATCH = 50;
const TOP_K = 20;

type SemanticBindings = Pick<Bindings, "AI" | "VECTORIZE">;

export function isSemanticAvailable(env: SemanticBindings): boolean {
  return Boolean(env.AI && env.VECTORIZE);
}

async function embed(ai: Ai, texts: string[]): Promise<number[][]> {
  const result = await ai.run(EMBEDDING_MODEL, { text: texts });
  if (!("data" in result) || !result.data || result.data.length !== texts.length) {
    throw new Error("Unexpected Workers AI embedding response");
  }
  return result.data;
}

/** Text embedded for a product: what a seller might describe it by. */
export function productEmbeddingText(p: {
  name: string;
  brand: string | null;
  category: string | null;
  description: string | null;
}): string {
  return [p.name, p.brand, p.category, p.description].filter(Boolean).join(" | ");
}

/**
 * Embeds up to `limit` pending products of the tenant and upserts their
 * vectors (namespace = tenant, id = product id). Without the AI/VECTORIZE
 * bindings products stay `pending`. Returns how many were embedded.
 */
export async function embedPendingProducts(
  env: SemanticBindings,
  db: Database,
  tenantId: string,
  limit = 100,
): Promise<number> {
  const { AI: ai, VECTORIZE: index } = env;
  if (!ai || !index) return 0;

  const pending = await db
    .select({
      id: product.id,
      name: product.name,
      brand: product.brand,
      category: product.category,
      description: product.description,
    })
    .from(product)
    .where(and(eq(product.tenantId, tenantId), eq(product.embeddingStatus, "pending"), isNull(product.deletedAt)))
    .limit(limit);

  for (const part of chunk(pending, EMBED_BATCH)) {
    const vectors = await embed(ai, part.map(productEmbeddingText));
    await index.upsert(part.map((p, i) => ({ id: p.id, values: vectors[i] ?? [], namespace: tenantId })));
    await db
      .update(product)
      .set({ embeddingStatus: "done" })
      .where(
        and(
          eq(product.tenantId, tenantId),
          inArray(
            product.id,
            part.map((p) => p.id),
          ),
        ),
      );
  }
  return pending.length;
}

/** Removes vectors of deleted products, if Vectorize is bound. */
export async function removeProductVectors(env: SemanticBindings, ids: string[]): Promise<void> {
  if (!env.VECTORIZE || ids.length === 0) return;
  for (const part of chunk(ids, 500)) await env.VECTORIZE.deleteByIds(part);
}

/** Lowest cosine similarity for a product of another business to count as similar. */
const SIMILAR_MIN_SCORE = 0.7;

/**
 * Products of each tenant that mean about the same as `text`, best first. The
 * text is embedded once. Empty without the bindings or on failure.
 */
export async function similarProductIds(
  env: SemanticBindings,
  tenantIds: string[],
  text: string,
  topK: number,
): Promise<Map<string, string[]>> {
  const { AI: ai, VECTORIZE: index } = env;
  if (!ai || !index) return new Map();
  try {
    const [vector] = await embed(ai, [text]);
    if (!vector) return new Map();
    const entries = await Promise.all(
      tenantIds.map(async (tenantId): Promise<[string, string[]]> => {
        const { matches } = await index.query(vector, { topK, namespace: tenantId });
        return [tenantId, matches.filter((match) => match.score >= SIMILAR_MIN_SCORE).map((match) => match.id)];
      }),
    );
    return new Map(entries);
  } catch (error) {
    console.error("Similar products failed", { error });
    return new Map();
  }
}

/**
 * Semantic product search shared by the POS and the admin panel: best match
 * first, at most 20, only active and non-deleted products of the tenant.
 */
export async function semanticSearch(
  env: SemanticBindings,
  db: Database,
  tenantId: string,
  query: string,
): Promise<SemanticSearchResult> {
  const { AI: ai, VECTORIZE: index } = env;
  if (!ai || !index) return { available: false, productIds: [] };
  const text = query.trim();
  if (!text) return { available: true, productIds: [] };

  try {
    const [vector] = await embed(ai, [text]);
    if (!vector) return { available: true, productIds: [] };
    const { matches } = await index.query(vector, { topK: TOP_K, namespace: tenantId });
    const ids = matches.map((match) => match.id);
    if (ids.length === 0) return { available: true, productIds: [] };

    const rows = await db
      .select({ id: product.id })
      .from(product)
      .where(
        and(
          eq(product.tenantId, tenantId),
          inArray(product.id, ids),
          eq(product.active, true),
          isNull(product.deletedAt),
        ),
      );
    const valid = new Set(rows.map((row) => row.id));
    return { available: true, productIds: ids.filter((id) => valid.has(id)) };
  } catch (error) {
    // Suggestions are best effort: the POS keeps its local results.
    console.error("Semantic search failed", { tenantId, error });
    return { available: true, productIds: [] };
  }
}
