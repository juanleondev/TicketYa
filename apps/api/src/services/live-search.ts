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

export type LiveEnv = Pick<Bindings, "INGEST_QUEUE" | "BETTER_AUTH_SECRET" | "SUSII_API_URL"> &
  Partial<Pick<Bindings, "ERP_CATALOG" | "ERP_SERVICE_SECRET">>;
interface LiveSource {
  row: typeof connector.$inferSelect;
  config: RestApiConnectorConfig;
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

const toLiveProduct = (id: string, input: ProductInput, stock: number | null): LiveProduct => ({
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
});

/** Bootstrap block that tells the registers which source confirms prices and stock. */
export async function getLiveSearchSettings(
  db: Database,
  tenantId: string,
): Promise<PosBootstrapResponse["liveSearch"]> {
  const source = await findLiveSource(db, tenantId);
  if (!source) return null;
  // Only what changes in the ERP is copied, minutes later. So its copy misses no product to search for,
  // and the time of the last sync would make current prices look old.
  if (isErp(source)) return { source: "el ERP", timeoutMs: timeoutOf(source), searchable: false, copySyncedAt: null };
  return {
    source: "Susii",
    timeoutMs: timeoutOf(source),
    searchable: true,
    copySyncedAt: source.row.lastSyncAt?.toISOString() ?? null,
  };
}

/**
 * Runs live queries against Susii within the connector's timeout.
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
  if (!source || isErp(source)) return UNAVAILABLE;

  let found: SusiiProduct[];
  let skipped: number;
  try {
    const queries = await prepare(source);
    // Nothing the source could know, e.g. a product of another connector: not the same as "not found".
    if (queries.length === 0) return UNAVAILABLE;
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
    return [toLiveProduct(id, input, stock)];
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

/** Stock of the store's own branch, with the others apart. Without a store, of the whole business. */
function stockFor(
  storeId: string | undefined,
  { stock }: CatalogProduct,
): Pick<LiveProduct, "stock" | "otherBranches"> {
  // A service, or a product whose stock the ERP does not have yet.
  if (stock.length === 0) return { stock: null };
  if (storeId === undefined) {
    // What a branch owes does not take away what another one has. Adding decimals may leave more than 4.
    const total = stock.reduce((sum, { quantity }) => sum + Math.max(0, quantity), 0);
    return { stock: Number(total.toFixed(4)) };
  }
  return {
    stock: stock.find((branch) => branch.storeId === storeId)?.quantity ?? null,
    otherBranches: stock
      .filter((branch) => branch.storeId !== storeId)
      .map(({ branchName, quantity }) => ({ name: branchName, stock: quantity })),
  };
}

/** Does not refresh the copy: the ERP already told TicketYa about the change, and the next cron brings it. */
async function liveErpProducts(
  env: LiveEnv,
  db: Database,
  tenantId: string,
  source: LiveSource,
  productIds: string[],
  storeId: string | undefined,
): Promise<PosLiveSearchResponse> {
  const rows = await db
    .select({ id: product.id, externalId: product.externalId })
    .from(product)
    .where(
      and(
        eq(product.tenantId, tenantId),
        eq(product.connectorId, source.row.id),
        inArray(product.id, [...new Set(productIds)]),
      ),
    );
  if (rows.length === 0) return UNAVAILABLE;
  let items: Map<string, CatalogProduct>;
  try {
    const externalIds = rows.map(({ externalId }) => externalId);
    const found = await lookupErpProducts({ env, tenantId }, externalIds, timeoutOf(source));
    items = new Map(found.map((item) => [item.id, item]));
  } catch (error) {
    console.warn("The ERP did not confirm a product", { connectorId: source.row.id, error });
    return UNAVAILABLE;
  }
  const products = rows.flatMap(({ id, externalId }): LiveProduct[] => {
    const item = items.get(externalId);
    if (!item?.active) return [];
    return [{ ...toLiveProduct(id, toProductInput(item), null), ...stockFor(storeId, item) }];
  });
  const unpriced = [...items.values()].filter((item) => !item.active && item.salePrice === 0).length;
  return { available: true, products, ...(unpriced > 0 && { skipped: unpriced }) };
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
  if (source && isErp(source)) return liveErpProducts(env, db, tenantId, source, productIds, storeId);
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
