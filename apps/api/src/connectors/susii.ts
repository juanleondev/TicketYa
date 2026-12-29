import { type ProductInput, productInputSchema, toCents } from "@ticketya/shared";
import { SourceError } from "./types";

/**
 * Client of the Susii sales system (https://sistema.susii.com). Its API has no
 * public documentation: what is known comes from exploring it with Rodafe's
 * account (`products/products/?business=<id>&page=&page_size=`, `search` matches
 * code, alias and name, `code` matches the code; `selling_price`, `buy_price` and
 * `quantity` in `currency_code`). The fields that carry the sale price and the
 * stock are therefore picked by the admin from a real sample instead of being
 * assumed here.
 */

const DEFAULT_BASE_URL = "https://api.susii.com";
const PRODUCTS_PATH = "/products/products/";
/** Safety net against a pagination that never ends. */
const MAX_PAGES = 200;
/** Largest page the API gives. */
const MAX_PAGE_SIZE = 100;
const SYNC_TIMEOUT_MS = 20_000;

export type SusiiAuthScheme = "Token" | "Bearer";
export type SusiiRow = Record<string, unknown>;

export interface SusiiAccount {
  businessId: string;
  token: string;
  authScheme: SusiiAuthScheme;
}

export interface SusiiMapping {
  priceField: string;
  stockField: string | null;
  /** Soles per dollar; null leaves products priced in dollars out. */
  usdRate: number | null;
}

export interface SusiiProduct {
  input: ProductInput;
  stock: number | null;
}

interface Page {
  rows: SusiiRow[];
  /** Size the API applied; searches add one more row to tell that there is another page. */
  pageSize: number;
  /** Total of products; null in searches, where the API skips counting. */
  count: number | null;
}

const isObject = (value: unknown): value is SusiiRow =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parsePage(body: unknown): Page {
  if (!isObject(body) || !Array.isArray(body.results)) {
    throw new SourceError("Susii respondió con un formato que no reconocemos.");
  }
  const rows = body.results.filter(isObject);
  return {
    rows,
    pageSize: typeof body.page_size === "number" ? body.page_size : rows.length,
    count: typeof body.count === "number" ? body.count : null,
  };
}

async function getPage(account: SusiiAccount, url: URL, signal: AbortSignal): Promise<Page> {
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(url, {
      headers: { authorization: `${account.authScheme} ${account.token}`, accept: "application/json" },
      // The token must never follow a redirect to another host.
      redirect: "manual",
      signal,
    });
    if (response.ok) body = await response.json();
    else await response.body?.cancel();
  } catch (error) {
    throw new SourceError("Susii no respondió. Inténtalo de nuevo en un momento.", { cause: error });
  }
  if (response.status === 401 || response.status === 403) {
    throw new SourceError("Susii rechazó el token. Revisa el token y el código de negocio.", { unauthorized: true });
  }
  if (!response.ok) throw new SourceError(`Susii respondió con un error (${response.status}).`);
  return parsePage(body);
}

function productsUrl(baseUrl: string | undefined, account: SusiiAccount, params: Record<string, string> = {}): URL {
  const url = new URL(PRODUCTS_PATH, baseUrl || DEFAULT_BASE_URL);
  url.searchParams.set("business", account.businessId);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  return url;
}

/** Whole catalog, page by page. Pages carry no link to the next one, only the total. */
export async function fetchSusiiRows(baseUrl: string | undefined, account: SusiiAccount): Promise<SusiiRow[]> {
  const rows = new Map<unknown, SusiiRow>();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = productsUrl(baseUrl, account, {
      page: String(page),
      page_size: String(MAX_PAGE_SIZE),
      // Stable order, so products created meanwhile do not hide others.
      ordering: "-pk",
    });
    const result = await getPage(account, url, AbortSignal.timeout(SYNC_TIMEOUT_MS));
    for (const row of result.rows) rows.set(row.id, row);
    const more = result.count === null ? result.rows.length > result.pageSize : rows.size < result.count;
    if (!more) return [...rows.values()];
    // An incomplete snapshot would delete the products of the missing pages.
    if (result.rows.length === 0) throw new SourceError("Susii no devolvió el catálogo completo.");
  }
  throw new SourceError("El catálogo de Susii tiene demasiadas páginas.");
}

/** First page of a live query: `search` (code, alias and name) or an exact `code`. */
export async function querySusiiRows(
  baseUrl: string | undefined,
  account: SusiiAccount,
  params: ({ search: string } | { code: string }) & { page_size: string },
  signal: AbortSignal,
): Promise<SusiiRow[]> {
  return (await getPage(account, productsUrl(baseUrl, account, params), signal)).rows;
}

/** Reads a sample, finding out which authorization scheme the token uses. */
export async function sampleSusii(
  baseUrl: string | undefined,
  credentials: Omit<SusiiAccount, "authScheme">,
): Promise<{ authScheme: SusiiAuthScheme; rows: SusiiRow[] }> {
  let rejected: unknown;
  for (const authScheme of ["Token", "Bearer"] as const) {
    const account = { ...credentials, authScheme };
    try {
      const { rows } = await getPage(account, productsUrl(baseUrl, account), AbortSignal.timeout(SYNC_TIMEOUT_MS));
      return { authScheme, rows };
    } catch (error) {
      if (!(error instanceof SourceError && error.unauthorized)) throw error;
      rejected = error;
    }
  }
  throw rejected;
}

/** Decimal strings (`"28.00"`) and numbers; anything else is not an amount. */
function toNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value.trim())) return Number(value);
  return null;
}

function readPath(row: SusiiRow, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => {
    if (Array.isArray(value)) return value[Number(key)];
    return isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;
  }, row);
}

// Numbers that are never a price or a stock, such as `min_quantity`.
const IGNORED_FIELD =
  /(^|[._])(id|pk|code|alias|barcode|business|category|brand|unit|user|order|position|type)$|(^|[._])(min|max)_/i;

/** What the store paid. Registers must never show it, so it cannot be picked as the price. */
export function isPurchaseField(path: string): boolean {
  return /cost|purchase|buy|compra/i.test(path);
}

/** Every numeric field a price or a stock can come from with its path, looking inside nested objects and lists. */
export function numericFields(value: unknown, prefix = "", depth = 0): Record<string, number> {
  const fields: Record<string, number> = {};
  if (depth > 3 || typeof value !== "object" || value === null) return fields;
  const entries = Array.isArray(value) ? [...value.entries()].slice(0, 5) : Object.entries(value);
  for (const [key, child] of entries) {
    const path = prefix ? `${prefix}.${key}` : String(key);
    const amount = toNumber(child);
    if (amount !== null) {
      if (!IGNORED_FIELD.test(path) && !isPurchaseField(path)) fields[path] = amount;
    } else Object.assign(fields, numericFields(child, path, depth + 1));
  }
  return fields;
}

/** Best guess for the admin to confirm. */
export function suggestFields(fields: string[]): { price: string | null; stock: string | null } {
  const prices = fields.filter((field) => /price|precio/i.test(field));
  return {
    price: prices.find((field) => /sale|sell|venta/i.test(field)) ?? prices[0] ?? null,
    stock: fields.find((field) => /stock|quantity|existenc/i.test(field)) ?? null,
  };
}

function text(value: unknown, max: number): string | null {
  // Relations may come expanded (`{ id, name }`) or as a bare id, which says nothing to a seller.
  const raw = isObject(value) ? value.name : value;
  if (typeof raw !== "string") return null;
  return raw.trim().slice(0, max) || null;
}

function code(value: unknown): string | null {
  return text(typeof value === "number" ? String(value) : value, 64);
}

/** Currency code of the price, or null when the product does not say it (soles). */
export function susiiCurrency(row: SusiiRow): string | null {
  const currency = row.currency_code ?? row.currency;
  return typeof currency === "string" && /^[A-Z]{3}$/.test(currency) ? currency : null;
}

/** Null when the product cannot be sold: no name, no price, or a price we cannot convert to soles. */
export function mapSusiiRow(row: SusiiRow, mapping: SusiiMapping): SusiiProduct | null {
  const price = toNumber(readPath(row, mapping.priceField));
  const currency = susiiCurrency(row) ?? "PEN";
  const inDollars = currency === "USD";
  const rate = inDollars ? mapping.usdRate : currency === "PEN" ? 1 : null;
  if (price === null || rate === null) return null;
  const active = row.is_active ?? row.active;
  const parsed = productInputSchema.safeParse({
    externalId: String(row.id ?? ""),
    sku: code(row.code),
    barcode: code(row.barcode),
    alias: code(row.alias),
    name: text(row.name, 300) ?? "",
    description: text(row.description, 2000),
    brand: text(row.brand, 120),
    category: text(row.category, 120),
    unit: text(row.unit, 32),
    price: Math.round(toCents(price) * rate),
    priceUsd: inDollars ? toCents(price) : null,
    active: active !== false,
  });
  if (!parsed.success) return null;
  return { input: parsed.data, stock: mapping.stockField ? toNumber(readPath(row, mapping.stockField)) : null };
}

/** Whether the field holds the price of some product, whatever its currency. */
export function hasPrice(rows: SusiiRow[], mapping: Pick<SusiiMapping, "priceField">): boolean {
  return rows.some((row) => toNumber(readPath(row, mapping.priceField)) !== null);
}

/** False when no product has the configured price field: the API changed, or the setup is wrong. */
export function hasPriceField(rows: SusiiRow[], mapping: SusiiMapping): boolean {
  return rows.some((row) => readPath(row, mapping.priceField) !== undefined);
}

export function mapSusiiRows(rows: SusiiRow[], mapping: SusiiMapping): SusiiProduct[] {
  const products = new Map<string, SusiiProduct>();
  for (const row of rows) {
    const product = mapSusiiRow(row, mapping);
    // Pages can overlap when the catalog changes while it is read.
    if (product) products.set(product.input.externalId, product);
  }
  return [...products.values()];
}
