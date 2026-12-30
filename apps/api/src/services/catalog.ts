import { type Database, schema } from "@ticketya/db";
import { buildSearchText } from "@ticketya/search";
import type { ProductInput, SyncPullQuery, SyncPullResponse } from "@ticketya/shared";
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { chunk } from "../lib/chunk";

const { product, syncRun, tenantSequence } = schema;

// D1 allows 100 bound parameters per statement; keep `IN (...)` lists below it.
const IN_CHUNK = 90;
// Statements per `db.batch` call.
const BATCH_CHUNK = 100;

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
      alias: row.alias,
      name: row.name,
      brand: row.brand,
      category: row.category,
      unit: row.unit,
      price: row.price,
      priceUsd: row.priceUsd,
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
export async function reserveSequence(db: Database, tenantId: string, name: string, count: number): Promise<number> {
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

type BatchItem = Parameters<Database["batch"]>[0][number];

async function runBatches(db: Database, statements: BatchItem[]): Promise<void> {
  for (const part of chunk(statements, BATCH_CHUNK)) {
    const [first, ...rest] = part;
    if (first) await db.batch([first, ...rest]);
  }
}

type ExistingProduct = Pick<
  typeof product.$inferSelect,
  | "id"
  | "externalId"
  | "sku"
  | "barcode"
  | "alias"
  | "name"
  | "description"
  | "brand"
  | "category"
  | "unit"
  | "price"
  | "priceUsd"
  | "active"
  | "sourceUpdatedAt"
  | "deletedAt"
  | "embeddingStatus"
  | "version"
>;

function productValues(input: ProductInput) {
  return {
    sku: input.sku ?? null,
    barcode: input.barcode ?? null,
    alias: input.alias ?? null,
    name: input.name,
    description: input.description ?? null,
    brand: input.brand ?? null,
    category: input.category ?? null,
    unit: input.unit ?? null,
    price: input.price,
    priceUsd: input.priceUsd ?? null,
    active: input.active,
    sourceUpdatedAt: input.sourceUpdatedAt ? new Date(input.sourceUpdatedAt) : null,
  };
}

/** Fields embedded for semantic search; changing them re-queues the embedding. */
function sameEmbeddingText(prev: ExistingProduct, next: ReturnType<typeof productValues>): boolean {
  return (
    prev.name === next.name &&
    prev.brand === next.brand &&
    prev.category === next.category &&
    prev.description === next.description
  );
}

function sameContent(prev: ExistingProduct, next: ReturnType<typeof productValues>): boolean {
  return (
    // Rows registered by a live search have no version yet: registers have not pulled them.
    prev.version > 0 &&
    prev.deletedAt === null &&
    sameEmbeddingText(prev, next) &&
    prev.sku === next.sku &&
    prev.barcode === next.barcode &&
    prev.alias === next.alias &&
    prev.unit === next.unit &&
    prev.price === next.price &&
    prev.priceUsd === next.priceUsd &&
    prev.active === next.active &&
    (prev.sourceUpdatedAt?.getTime() ?? null) === (next.sourceUpdatedAt?.getTime() ?? null)
  );
}

/**
 * Upserts connector products and returns how many were created or changed.
 * Unchanged products only record `lastSeenRunId` (for full-snapshot deletes)
 * and keep their version, so registers pull just the real changes.
 */
export async function upsertProducts(
  db: Database,
  tenantId: string,
  connectorId: string,
  runId: string,
  products: ProductInput[],
): Promise<number> {
  if (products.length === 0) return 0;

  const existing = new Map<string, ExistingProduct>();
  const externalIds = [...new Set(products.map((p) => p.externalId))];
  for (const ids of chunk(externalIds, IN_CHUNK)) {
    const rows = await db
      .select({
        id: product.id,
        externalId: product.externalId,
        sku: product.sku,
        barcode: product.barcode,
        alias: product.alias,
        name: product.name,
        description: product.description,
        brand: product.brand,
        category: product.category,
        unit: product.unit,
        price: product.price,
        priceUsd: product.priceUsd,
        active: product.active,
        sourceUpdatedAt: product.sourceUpdatedAt,
        deletedAt: product.deletedAt,
        embeddingStatus: product.embeddingStatus,
        version: product.version,
      })
      .from(product)
      .where(
        and(eq(product.tenantId, tenantId), eq(product.connectorId, connectorId), inArray(product.externalId, ids)),
      );
    for (const row of rows) existing.set(row.externalId, row);
  }

  const unchangedIds: string[] = [];
  const changed: Array<{ input: ProductInput; values: ReturnType<typeof productValues>; prev?: ExistingProduct }> = [];
  for (const input of products) {
    const values = productValues(input);
    const prev = existing.get(input.externalId);
    if (prev && sameContent(prev, values)) unchangedIds.push(prev.id);
    else changed.push({ input, values, prev });
  }

  const now = new Date();
  const statements: BatchItem[] = [];
  if (changed.length > 0) {
    const firstVersion = await reserveSequence(db, tenantId, "product_version", changed.length);
    // One statement per row: D1 caps bound parameters per query at 100.
    changed.forEach(({ input, values, prev }, i) => {
      const row = {
        ...values,
        searchText: buildSearchText(input),
        // A soft-deleted product lost its vector (`removeProductVectors`), so restoring it re-embeds it.
        embeddingStatus:
          prev && prev.deletedAt === null && sameEmbeddingText(prev, values)
            ? prev.embeddingStatus
            : ("pending" as const),
        lastSeenRunId: runId,
        version: firstVersion + i,
        updatedAt: now,
        deletedAt: null,
      };
      statements.push(
        db
          .insert(product)
          .values({ id: crypto.randomUUID(), tenantId, connectorId, externalId: input.externalId, ...row })
          .onConflictDoUpdate({ target: [product.tenantId, product.connectorId, product.externalId], set: row }),
      );
    });
  }
  for (const ids of chunk(unchangedIds, IN_CHUNK)) {
    statements.push(db.update(product).set({ lastSeenRunId: runId }).where(inArray(product.id, ids)));
  }
  await runBatches(db, statements);
  return changed.length;
}

/**
 * Matches products just read from the source with their rows, by `externalId`.
 * Unknown ones are inserted with version 0, so a sale note can reference them
 * at once; only the ingest consumer may hand out real versions (see
 * `max_concurrency` in wrangler.jsonc). `stale` are the products the caller
 * must enqueue for ingest because the copy is missing or outdated.
 */
export async function registerLiveProducts(
  db: Database,
  tenantId: string,
  connectorId: string,
  products: ProductInput[],
): Promise<{ ids: Map<string, string>; stale: ProductInput[] }> {
  const ids = new Map<string, string>();
  const stale: ProductInput[] = [];
  if (products.length === 0) return { ids, stale };

  const find = async (externalIds: string[]) => {
    const rows = [];
    for (const part of chunk(externalIds, IN_CHUNK)) {
      rows.push(
        ...(await db
          .select()
          .from(product)
          .where(
            and(
              eq(product.tenantId, tenantId),
              eq(product.connectorId, connectorId),
              inArray(product.externalId, part),
            ),
          )),
      );
    }
    return rows;
  };

  const existing = new Map((await find(products.map((p) => p.externalId))).map((row) => [row.externalId, row]));
  const missing: ProductInput[] = [];
  for (const input of products) {
    const prev = existing.get(input.externalId);
    if (prev) ids.set(input.externalId, prev.id);
    else missing.push(input);
    if (!prev || !sameContent(prev, productValues(input))) stale.push(input);
  }
  if (missing.length > 0) {
    await runBatches(
      db,
      missing.map((input) =>
        db
          .insert(product)
          .values({
            id: crypto.randomUUID(),
            tenantId,
            connectorId,
            externalId: input.externalId,
            ...productValues(input),
            searchText: buildSearchText(input),
            version: 0,
          })
          // Another register may have found the same product at the same time.
          .onConflictDoNothing(),
      ),
    );
    for (const row of await find(missing.map((p) => p.externalId))) ids.set(row.externalId, row.id);
  }
  return { ids, stale };
}

/**
 * Finalizes a full snapshot: soft-deletes the connector's products that the
 * run did not include, each with its own new version so registers pull the
 * deletion. Returns the deleted product IDs.
 */
export async function softDeleteMissingProducts(
  db: Database,
  tenantId: string,
  connectorId: string,
  runId: string,
): Promise<string[]> {
  const stale = await db
    .select({ id: product.id })
    .from(product)
    .where(
      and(
        eq(product.tenantId, tenantId),
        eq(product.connectorId, connectorId),
        isNull(product.deletedAt),
        or(isNull(product.lastSeenRunId), ne(product.lastSeenRunId, runId)),
      ),
    );
  const ids = stale.map((row) => row.id);
  await setWithNewVersions(db, tenantId, ids, { deletedAt: new Date() });
  return ids;
}

/** Changes these products, each with its own new version so registers pull them. Only for the ingest consumer. */
async function setWithNewVersions(
  db: Database,
  tenantId: string,
  ids: string[],
  values: Partial<Pick<typeof product.$inferSelect, "deletedAt" | "embeddingStatus">>,
): Promise<void> {
  if (ids.length === 0) return;
  const firstVersion = await reserveSequence(db, tenantId, "product_version", ids.length);
  const updatedAt = new Date();
  await runBatches(
    db,
    ids.map((id, i) =>
      db
        .update(product)
        .set({ ...values, version: firstVersion + i, updatedAt })
        .where(and(eq(product.tenantId, tenantId), eq(product.id, id))),
    ),
  );
}

/**
 * Brings back the products that a connector had when another source replaced it, and returns how many.
 * Those that its last full snapshot had already left out stay deleted. Null when it has none to sell,
 * or never finished a full snapshot: then what it has can be only a part.
 */
export async function restoreProducts(db: Database, tenantId: string, connectorId: string): Promise<number | null> {
  const ofConnector = and(eq(syncRun.tenantId, tenantId), eq(syncRun.connectorId, connectorId));
  const lastFull = await db.query.syncRun.findFirst({
    where: and(ofConnector, eq(syncRun.mode, "full"), eq(syncRun.status, "succeeded")),
    orderBy: [desc(syncRun.startedAt), desc(syncRun.id)],
    columns: { startedAt: true },
  });
  if (!lastFull) return null;

  const mine = and(eq(product.tenantId, tenantId), eq(product.connectorId, connectorId));
  const seenSince = db
    .select({ id: syncRun.id })
    .from(syncRun)
    .where(and(ofConnector, gte(syncRun.startedAt, lastFull.startedAt)));
  const replaced = await db
    .select({ id: product.id })
    .from(product)
    .where(and(mine, isNotNull(product.deletedAt), inArray(product.lastSeenRunId, seenSince)));
  // Their vectors were removed with them.
  await setWithNewVersions(
    db,
    tenantId,
    replaced.map(({ id }) => id),
    { deletedAt: null, embeddingStatus: "pending" },
  );
  const forSale = await db.query.product.findFirst({
    where: and(mine, isNull(product.deletedAt)),
    columns: { id: true },
  });
  return forSale ? replaced.length : null;
}
