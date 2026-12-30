import type { CatalogProduct } from "@ticketya/contracts";
import { type Database, schema } from "@ticketya/db";
import {
  type LiveProduct,
  newId,
  type PosBootstrapResponse,
  type PosLiveSearchResponse,
  type ProductInput,
  type RestApiConnectorConfig,
} from "@ticketya/shared";
import { and, asc, eq, inArray } from "drizzle-orm";
import { ERP_PROVIDER } from "../connectors";
import { lookupErpProducts, toProductInput } from "../connectors/erp-provider";
import { hasPriceField, mapSusiiRows, querySusiiRows, type SusiiRow } from "../connectors/susii";
import { openSusiiConfig } from "../connectors/susii-provider";
import type { Bindings, IngestMessage } from "../types";
import { registerLiveProducts } from "./catalog";
import { parseConfig } from "./connectors";

const { connector, product } = schema;

export const DEFAULT_LIVE_TIMEOUT_MS = 1500;
/** Products returned per search, like the local search of the POS. */
const LIVE_LIMIT = 40;
const UNAVAILABLE: PosLiveSearchResponse = { available: false, products: [] };

export type LiveEnv = Pick<Bindings, "INGEST_QUEUE" | "BETTER_AUTH_SECRET" | "SUSII_API_URL"> &
  Partial<Pick<Bindings, "ERP_CATALOG" | "ERP_SERVICE_SECRET">>;
interface LiveSource {
  row: typeof connector.$inferSelect;
  config: RestApiConnectorConfig;
}

/** What the source knows now, and how many matches it cannot sell. */
interface Found {
  products: Array<Pick<LiveProduct, "stock" | "otherBranches"> & { input: ProductInput }>;
  skipped: number;
}

const isErp = ({ config }: LiveSource) => config.provider === ERP_PROVIDER;
const timeoutOf = ({ config }: LiveSource) => config.timeoutMs ?? DEFAULT_LIVE_TIMEOUT_MS;

/** The tenant's active connector whose system answers live, if any. */
async function findLiveSource(db: Database, tenantId: string): Promise<LiveSource | null> {
  const rows = await db
    .select()
    .from(connector)
    .where(and(eq(connector.tenantId, tenantId), eq(connector.type, "rest_api"), eq(connector.status, "active")))
    .orderBy(asc(connector.createdAt));
  for (const row of rows) {
    const config = parseConfig(row);
    if (config?.provider === ERP_PROVIDER || (config?.provider === "susii" && config.susii)) return { row, config };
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
    source: isErp(source) ? "el ERP" : "Susii",
    timeoutMs: timeoutOf(source),
    // The copy already has every product of the ERP, minutes after it changes.
    searchable: !isErp(source),
    copySyncedAt: source.row.lastSyncAt?.toISOString() ?? null,
  };
}

type SusiiQuery = { search: string } | { code: string };

/** Null when Susii's answer cannot be used. */
async function askSusii(
  env: LiveEnv,
  tenantId: string,
  source: LiveSource,
  queries: SusiiQuery[],
): Promise<Found | null> {
  const { account, mapping } = await openSusiiConfig(source.config, { env, tenantId });
  const signal = AbortSignal.timeout(timeoutOf(source));
  const pages: SusiiRow[][] = await Promise.all(
    queries.map((query) =>
      querySusiiRows(env.SUSII_API_URL, account, { ...query, page_size: String(LIVE_LIMIT) }, signal),
    ),
  );
  const rows = pages.flat();
  if (rows.length > 0 && !hasPriceField(rows, mapping)) {
    console.warn("Live search without the price field", { connectorId: source.row.id });
    return null;
  }
  const sellable = mapSusiiRows(rows, mapping);
  // Products in dollars without an exchange rate, or with no price, are an answer, not a failure of the source.
  const skipped = new Set(rows.map((row) => row.id)).size - sellable.length;
  return { products: sellable.slice(0, LIVE_LIMIT), skipped };
}

/** Stock of the store's own branch, with the others apart. Without a store, of the whole business. */
function stockFor(storeId: string | undefined, { stock }: CatalogProduct) {
  if (storeId === undefined) {
    // The branches have at most 4 decimals; adding them may leave more.
    const total = stock.reduce((sum, { quantity }) => sum + quantity, 0);
    return { stock: Number(total.toFixed(4)) };
  }
  return {
    stock: stock.find((branch) => branch.storeId === storeId)?.quantity ?? null,
    otherBranches: stock
      .filter((branch) => branch.storeId !== storeId)
      .map(({ branchName, quantity }) => ({ name: branchName, stock: quantity })),
  };
}

/**
 * Asks the store's system, which has the connector's timeout to answer. Any
 * failure answers `available: false`, so the register shows its copy. What the
 * source returns also refreshes the copy, through the ingest queue.
 */
async function answerLive(
  env: LiveEnv,
  db: Database,
  tenantId: string,
  source: LiveSource,
  waitUntil: (task: Promise<unknown>) => void,
  ask: () => Promise<Found | null>,
): Promise<PosLiveSearchResponse> {
  let found: Found | null;
  try {
    found = await ask();
  } catch (error) {
    console.warn("Live search failed", { connectorId: source.row.id, error });
    return UNAVAILABLE;
  }
  if (!found) return UNAVAILABLE;

  const { ids, stale } = await registerLiveProducts(
    db,
    tenantId,
    source.row.id,
    found.products.map((item) => item.input),
  );
  if (stale.length > 0) {
    const message: IngestMessage = {
      tenantId,
      connectorId: source.row.id,
      batch: { mode: "incremental", runId: newId(), index: 0, final: true, totalBatches: 1, products: stale },
    };
    waitUntil(env.INGEST_QUEUE.send(message).catch((error) => console.error("Live refresh not enqueued", error)));
  }

  const products = found.products.flatMap(({ input, stock, otherBranches }): LiveProduct[] => {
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
        ...(otherBranches && { otherBranches }),
      },
    ];
  });
  return { available: true, products, ...(found.skipped > 0 && { skipped: found.skipped }) };
}

export async function liveSearch(
  env: LiveEnv,
  db: Database,
  tenantId: string,
  q: string,
  waitUntil: (task: Promise<unknown>) => void,
): Promise<PosLiveSearchResponse> {
  const source = await findLiveSource(db, tenantId);
  if (!source || isErp(source)) return UNAVAILABLE;
  return answerLive(env, db, tenantId, source, waitUntil, () => askSusii(env, tenantId, source, [{ search: q }]));
}

/**
 * Current data of products the device found in its copy. `storeId` is the one that asks; without it, for
 * example for another business, the stock is that of the whole business.
 */
export async function liveProducts(
  env: LiveEnv,
  db: Database,
  tenantId: string,
  productIds: string[],
  waitUntil: (task: Promise<unknown>) => void,
  storeId?: string,
): Promise<PosLiveSearchResponse> {
  const source = await findLiveSource(db, tenantId);
  if (!source) return UNAVAILABLE;
  const rows = await db
    .select({ sku: product.sku, externalId: product.externalId })
    .from(product)
    .where(
      and(
        eq(product.tenantId, tenantId),
        eq(product.connectorId, source.row.id),
        inArray(product.id, [...new Set(productIds)]),
      ),
    );
  // Nothing the source could know, e.g. a product of another connector: not the same as "not found".
  const codes = rows.flatMap(({ sku }) => (sku ? [{ code: sku }] : []));
  if ((isErp(source) ? rows : codes).length === 0) return UNAVAILABLE;

  const result = await answerLive(env, db, tenantId, source, waitUntil, async () => {
    if (!isErp(source)) return askSusii(env, tenantId, source, codes);
    const ids = rows.map(({ externalId }) => externalId);
    const items = await lookupErpProducts({ env, tenantId }, ids, timeoutOf(source));
    return { products: items.map((item) => ({ input: toProductInput(item), ...stockFor(storeId, item) })), skipped: 0 };
  });
  // A code may match more products than the requested ones.
  return { ...result, products: result.products.filter((item) => productIds.includes(item.id)) };
}
