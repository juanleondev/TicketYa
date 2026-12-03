import { env } from "cloudflare:workers";
import { createDb, schema } from "@ticketya/db";
import type { ProductSearchResponse } from "@ticketya/shared";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { processIngestMessage } from "../src/queues/ingest";
import { upsertProducts } from "../src/services/catalog";
import { buildFtsQuery, searchProducts } from "../src/services/products";
import { embedPendingProducts, semanticSearch } from "../src/services/semantic";
import { createFakeAi, createFakeVectorize } from "./fakes";
import { createOnboardedOwner } from "./helpers";
import { seedTenant } from "./seed";

const db = createDb(env.DB);

async function seedCatalog() {
  const { tenantId, connectorId } = await seedTenant();
  await upsertProducts(db, tenantId, connectorId, "run_1", [
    { externalId: "1", name: "Kitchen faucet", brand: "Vainsa", category: "Plumbing", price: 4990, active: true },
    { externalId: "2", name: "Bathroom tap", brand: "Trébol", category: "Plumbing", price: 3990, active: true },
    { externalId: "3", name: "Claw hammer 16 oz", brand: "Stanley", category: "Tools", price: 2990, active: true },
    { externalId: "4", name: "Garden faucet", category: "Garden", price: 1990, active: false },
  ]);
  const rows = await db
    .select({ id: schema.product.id, externalId: schema.product.externalId })
    .from(schema.product)
    .where(eq(schema.product.tenantId, tenantId));
  const ids = Object.fromEntries(rows.map((row) => [row.externalId, row.id])) as Record<string, string>;
  return { tenantId, connectorId, ids };
}

const statusOf = async (tenantId: string) =>
  (
    await db
      .select({ status: schema.product.embeddingStatus })
      .from(schema.product)
      .where(eq(schema.product.tenantId, tenantId))
  ).map((row) => row.status);

describe("semantic search", () => {
  it("is unavailable without bindings and leaves products pending", async () => {
    const { tenantId } = await seedCatalog();
    expect(await embedPendingProducts({}, db, tenantId)).toBe(0);
    expect(await semanticSearch({}, db, tenantId, "faucet")).toEqual({ available: false, productIds: [] });
    expect(new Set(await statusOf(tenantId))).toEqual(new Set(["pending"]));
  });

  it("embeds pending products in batches of 50 under the tenant namespace", async () => {
    const { tenantId, connectorId } = await seedTenant();
    await upsertProducts(
      db,
      tenantId,
      connectorId,
      "run_1",
      Array.from({ length: 60 }, (_, i) => ({
        externalId: `p${i}`,
        name: `Wood screw ${i}`,
        price: 100,
        active: true,
      })),
    );
    const { ai, calls } = createFakeAi();
    const { index, vectors } = createFakeVectorize();
    expect(await embedPendingProducts({ AI: ai, VECTORIZE: index }, db, tenantId)).toBe(60);
    expect(calls).toEqual([50, 10]);
    expect(vectors.size).toBe(60);
    expect(new Set([...vectors.values()].map((v) => v.namespace))).toEqual(new Set([tenantId]));
    expect(new Set(await statusOf(tenantId))).toEqual(new Set(["done"]));

    // A price change keeps the embedding; a name change queues it again.
    await upsertProducts(db, tenantId, connectorId, "run_2", [
      { externalId: "p0", name: "Wood screw 0", price: 200, active: true },
      { externalId: "p1", name: "Drywall screw 1", price: 100, active: true },
    ]);
    const pending = await db
      .select({ externalId: schema.product.externalId })
      .from(schema.product)
      .where(and(eq(schema.product.tenantId, tenantId), eq(schema.product.embeddingStatus, "pending")));
    expect(pending.map((row) => row.externalId)).toEqual(["p1"]);
  });

  it("finds active products of the tenant by meaning", async () => {
    const { tenantId, ids } = await seedCatalog();
    const other = await seedCatalog();
    const { ai } = createFakeAi();
    const { index } = createFakeVectorize();
    const bindings = { AI: ai, VECTORIZE: index };
    await embedPendingProducts(bindings, db, tenantId);
    await embedPendingProducts(bindings, db, other.tenantId);

    const result = await semanticSearch(bindings, db, tenantId, "spigot");
    expect(result.available).toBe(true);
    // "spigot" means faucet/tap; the inactive garden faucet and the other tenant are excluded.
    expect(new Set(result.productIds)).toEqual(new Set([ids["1"], ids["2"]]));
  });

  it("embeds after ingest and removes vectors of products deleted by a full snapshot", async () => {
    const { tenantId, connectorId, ids } = await seedCatalog();
    const { ai } = createFakeAi();
    const { index, vectors } = createFakeVectorize();
    const bindings = { ...env, AI: ai, VECTORIZE: index };
    const runId = crypto.randomUUID();

    await processIngestMessage(bindings, db, {
      tenantId,
      connectorId,
      batch: {
        mode: "full",
        runId,
        index: 0,
        final: true,
        totalBatches: 1,
        products: [{ externalId: "1", name: "Kitchen faucet", price: 5290, active: true }],
      },
    });
    expect([...vectors.keys()]).toEqual([ids["1"]]);
    const run = await db.query.syncRun.findFirst({ where: eq(schema.syncRun.id, runId) });
    expect(run).toMatchObject({ status: "succeeded", deleted: 3 });

    // A product the next snapshot includes again gets its vector back.
    const nextRunId = crypto.randomUUID();
    await processIngestMessage(bindings, db, {
      tenantId,
      connectorId,
      batch: {
        mode: "full",
        runId: nextRunId,
        index: 0,
        final: true,
        totalBatches: 1,
        products: [
          { externalId: "1", name: "Kitchen faucet", price: 5290, active: true },
          { externalId: "2", name: "Bathroom tap", brand: "Trébol", category: "Plumbing", price: 3990, active: true },
        ],
      },
    });
    expect(new Set(vectors.keys())).toEqual(new Set([ids["1"], ids["2"]]));
    expect(await semanticSearch(bindings, db, tenantId, "spigot")).toMatchObject({
      productIds: expect.arrayContaining([ids["2"]]),
    });
  });
  it("does not fail the run when Workers AI is down", async () => {
    const { tenantId, connectorId } = await seedTenant();
    const { index } = createFakeVectorize();
    const ai = {
      run: async () => {
        throw new Error("AI unavailable");
      },
    } as unknown as Ai;
    const runId = crypto.randomUUID();
    await processIngestMessage({ ...env, AI: ai, VECTORIZE: index }, db, {
      tenantId,
      connectorId,
      batch: {
        mode: "full",
        runId,
        index: 0,
        final: true,
        totalBatches: 1,
        products: [{ externalId: "1", name: "Kitchen faucet", price: 4990, active: true }],
      },
    });
    expect(await db.query.syncRun.findFirst({ where: eq(schema.syncRun.id, runId) })).toMatchObject({
      status: "succeeded",
    });
    expect(await statusOf(tenantId)).toEqual(["pending"]);
  });
});

describe("admin product search", () => {
  it("builds prefix FTS queries with synonyms", () => {
    expect(buildFtsQuery("Grifo 1/2", [["grifo", "llave"]])).toBe('("grifo"* OR "llave"*) AND ("media_pulgada"*)');
    expect(buildFtsQuery("  ", [])).toBeNull();
  });

  it("matches text first and appends semantic-only matches", async () => {
    const { tenantId, ids } = await seedCatalog();
    const { ai } = createFakeAi();
    const { index } = createFakeVectorize();
    const bindings = { AI: ai, VECTORIZE: index };
    await embedPendingProducts(bindings, db, tenantId);

    const result = await searchProducts(bindings, db, tenantId, { q: "faucet", limit: 20 });
    expect(result.semanticAvailable).toBe(true);
    // Text matches (BM25 order) include inactive products; the semantic-only match comes last.
    const [first, second, third, ...rest] = result.products;
    expect(new Set([first?.id, second?.id])).toEqual(new Set([ids["1"], ids["4"]]));
    expect([first?.match, second?.match]).toEqual(["text", "text"]);
    expect([third?.id, third?.match]).toEqual([ids["2"], "semantic"]);
    expect(rest).toEqual([]);

    const prefix = await searchProducts({}, db, tenantId, { q: "ham stan", limit: 20 });
    expect(prefix).toEqual({
      products: [expect.objectContaining({ id: ids["3"], match: "text" })],
      semanticAvailable: false,
    });
  });

  it("is served at GET /admin/products with tenant synonyms", async () => {
    const { client, tenantId } = await createOnboardedOwner();
    const { connectorId } = await seedTenant({ tenantId });
    await upsertProducts(db, tenantId, connectorId, "run_1", [
      { externalId: "1", name: "Kitchen faucet", price: 4990, active: true },
    ]);
    await env.DB.prepare("INSERT INTO synonym (id, tenant_id, terms, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .bind(crypto.randomUUID(), tenantId, JSON.stringify(["faucet", "tap"]), Date.now(), Date.now())
      .run();

    const result = await client.json<ProductSearchResponse>("/v1/admin/products?q=tap");
    expect(result.products.map((p) => p.name)).toContain("Kitchen faucet");
    expect(result.semanticAvailable).toBe(false);
  });
});
