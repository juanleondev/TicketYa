import { type Database, schema } from "@ticketya/db";
import {
  type LiveProduct,
  newId,
  type PosBootstrapResponse,
  type PosLiveSearchResponse,
  type RestApiConnectorConfig,
} from "@ticketya/shared";
import { and, asc, eq, inArray } from "drizzle-orm";
import { hasPriceField, mapSusiiRows, querySusiiRows, type SusiiProduct, type SusiiRow } from "../connectors/susii";
import { openSusiiConfig } from "../connectors/susii-provider";
import type { Bindings, IngestMessage } from "../types";
import { registerLiveProducts } from "./catalog";
import { parseConfig } from "./connectors";

const { connector, product } = schema;

export const DEFAULT_LIVE_TIMEOUT_MS = 1500;
/** Products returned per search, like the local search of the POS. */
const LIVE_LIMIT = 40;
const UNAVAILABLE: PosLiveSearchResponse = { available: false, products: [] };

export type LiveEnv = Pick<Bindings, "INGEST_QUEUE" | "BETTER_AUTH_SECRET" | "SUSII_API_URL">;
interface LiveSource {
  row: typeof connector.$inferSelect;
  config: RestApiConnectorConfig;
}

/** The tenant's active connector whose system can be searched live, if any. */
async function findLiveSource(db: Database, tenantId: string): Promise<LiveSource | null> {
  const rows = await db
    .select()
    .from(connector)
    .where(and(eq(connector.tenantId, tenantId), eq(connector.type, "rest_api"), eq(connector.status, "active")))
    .orderBy(asc(connector.createdAt));
  for (const row of rows) {
    const config = parseConfig(row);
    if (config?.provider === "susii" && config.susii) return { row, config };
  }
  return null;
}

/** Bootstrap block that tells the registers which source confirms prices and stock. */
export async function getLiveSearchSettings(
  db: Database,
  tenantId: string,
): Promise<PosBootstrapResponse["liveSearch"]> {
  const source = await findLiveSource(db, tenantId);
  if (!source) return null;
  return {
    source: "Susii",
    timeoutMs: source.config.timeoutMs ?? DEFAULT_LIVE_TIMEOUT_MS,
    copySyncedAt: source.row.lastSyncAt?.toISOString() ?? null,
  };
}

/**
 * Runs live queries against the store's system within the connector's timeout.
 * Any failure answers `available: false`, so the register shows its copy. What
 * the source returns also refreshes the copy, through the ingest queue.
 */
async function queryLive(
  env: LiveEnv,
  db: Database,
  tenantId: string,
  waitUntil: (task: Promise<unknown>) => void,
  prepare: (source: LiveSource) => Promise<Array<{ search: string } | { code: string }>>,
): Promise<PosLiveSearchResponse> {
  const source = await findLiveSource(db, tenantId);
  if (!source) return UNAVAILABLE;

  let found: SusiiProduct[];
  let skipped: number;
  try {
    const queries = await prepare(source);
    // Nothing the source could know, e.g. a product of another connector: not the same as "not found".
    if (queries.length === 0) return UNAVAILABLE;
    const { account, mapping } = await openSusiiConfig(source.config, { env, tenantId });
    const signal = AbortSignal.timeout(source.config.timeoutMs ?? DEFAULT_LIVE_TIMEOUT_MS);
    const pages: SusiiRow[][] = await Promise.all(
      queries.map((query) =>
        querySusiiRows(env.SUSII_API_URL, account, { ...query, page_size: String(LIVE_LIMIT) }, signal),
      ),
    );
    const rows = pages.flat();
    if (rows.length > 0 && !hasPriceField(rows, mapping)) {
      console.warn("Live search without the price field", { connectorId: source.row.id });
      return UNAVAILABLE;
    }
    const sellable = mapSusiiRows(rows, mapping);
    // Products in dollars without an exchange rate, or with no price, are an answer, not a failure of the source.
    skipped = new Set(rows.map((row) => row.id)).size - sellable.length;
    found = sellable.slice(0, LIVE_LIMIT);
  } catch (error) {
    console.warn("Live search failed", { connectorId: source.row.id, error });
    return UNAVAILABLE;
  }

  const { ids, stale } = await registerLiveProducts(
    db,
    tenantId,
    source.row.id,
    found.map((item) => item.input),
  );
  if (stale.length > 0) {
    const message: IngestMessage = {
      tenantId,
      connectorId: source.row.id,
      batch: { mode: "incremental", runId: newId(), index: 0, final: true, totalBatches: 1, products: stale },
    };
    waitUntil(env.INGEST_QUEUE.send(message).catch((error) => console.error("Live refresh not enqueued", error)));
  }

  const products = found.flatMap(({ input, stock }): LiveProduct[] => {
    const id = ids.get(input.externalId);
    if (!id || !input.active) return [];
    return [
      {
        id,
        externalId: input.externalId,
        sku: input.sku ?? null,
        barcode: input.barcode ?? null,
        alias: input.alias ?? null,
        name: input.name,
        brand: input.brand ?? null,
        category: input.category ?? null,
        unit: input.unit ?? null,
        price: input.price,
        priceUsd: input.priceUsd ?? null,
        stock,
      },
    ];
  });
  return { available: true, products, ...(skipped > 0 && { skipped }) };
}

export function liveSearch(
  env: LiveEnv,
  db: Database,
  tenantId: string,
  q: string,
  waitUntil: (task: Promise<unknown>) => void,
): Promise<PosLiveSearchResponse> {
  return queryLive(env, db, tenantId, waitUntil, async () => [{ search: q }]);
}

/** Current data of products the device found in its copy, looked up by code. */
export async function liveProducts(
  env: LiveEnv,
  db: Database,
  tenantId: string,
  productIds: string[],
  waitUntil: (task: Promise<unknown>) => void,
): Promise<PosLiveSearchResponse> {
  const result = await queryLive(env, db, tenantId, waitUntil, async ({ row }) => {
    const rows = await db
      .select({ sku: product.sku })
      .from(product)
      .where(
        and(
          eq(product.tenantId, tenantId),
          eq(product.connectorId, row.id),
          inArray(product.id, [...new Set(productIds)]),
        ),
      );
    return rows.flatMap(({ sku }) => (sku ? [{ code: sku }] : []));
  });
  // A code may match more products than the requested ones.
  return { ...result, products: result.products.filter((item) => productIds.includes(item.id)) };
}
