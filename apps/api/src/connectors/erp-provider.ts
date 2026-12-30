import {
  type CatalogProduct,
  type CustomerNameAnswer,
  type CustomerNameRequest,
  customerNameAnswerSchema,
  type ErpCatalog,
  type PrintDocumentAnswer,
  type PrintDocumentRequest,
  parseMessage,
  printDocumentAnswerSchema,
  type ShareDocumentAnswer,
  shareDocumentAnswerSchema,
} from "@ticketya/contracts";
import type { ProductInput } from "@ticketya/shared";
import { type CatalogProvider, type ProviderContext, ProviderNotConfiguredError, SourceError } from "./types";

const PAGE_SIZE = 500;
/** 100,000 products. Only an ERP that never says it finished would reach it. */
const MAX_PAGES = 200;
const PAGE_TIMEOUT_MS = 20_000;

export function toProductInput(item: CatalogProduct): ProductInput {
  return {
    externalId: item.id,
    sku: item.sku,
    barcode: item.barcode,
    alias: item.alias,
    name: item.name,
    description: item.description,
    brand: item.brand,
    category: item.category,
    unit: item.unit,
    price: item.salePrice,
    priceUsd: item.salePriceUsd,
    active: item.active,
    // Without the date: registers only download again what changed for them.
    sourceUpdatedAt: null,
  };
}

class ErpTimeoutError extends Error {
  override name = "ErpTimeoutError";
}

async function withTimeout<T>(task: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ErpTimeoutError("The ERP took too long")), ms);
  });
  try {
    return await Promise.race([task, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function openErp({ env }: Pick<ProviderContext, "env">): { erp: ErpCatalog; secret: string } {
  if (!env.ERP_CATALOG || !env.ERP_SERVICE_SECRET) throw new ProviderNotConfiguredError();
  return { erp: env.ERP_CATALOG as ErpCatalog, secret: env.ERP_SERVICE_SECRET };
}

/** Price and stock of each branch at this moment. Throws when the ERP does not answer in time. */
export async function lookupErpProducts(
  context: ProviderContext,
  productIds: string[],
  timeoutMs: number,
): Promise<CatalogProduct[]> {
  const { erp, secret } = openErp(context);
  const { tenantId } = context;
  const message = parseMessage(await withTimeout(erp.lookup(secret, { tenantId, productIds }), timeoutMs));
  if (message.type !== "catalog.lookup" || message.tenantId !== tenantId) {
    throw new Error("The ERP answered something else");
  }
  return message.data.products;
}

/** The boleta or factura of a sale, for its paper. With `preview` it is not given to anybody. Throws when the ERP does not answer in time. */
export async function printErpDocument(
  { env }: Pick<ProviderContext, "env">,
  request: PrintDocumentRequest,
  { preview, timeoutMs }: { preview: boolean; timeoutMs: number },
): Promise<PrintDocumentAnswer> {
  const { erp, secret } = openErp({ env });
  const answer = preview ? erp.previewDocument(secret, request) : erp.printDocument(secret, request);
  return printDocumentAnswerSchema.parse(await withTimeout(answer, timeoutMs));
}

/** A link to a boleta or factura for the customer. Throws when the ERP does not answer in time. */
export async function shareErpDocument(
  { env }: Pick<ProviderContext, "env">,
  request: PrintDocumentRequest,
  timeoutMs: number,
): Promise<ShareDocumentAnswer> {
  const { erp, secret } = openErp({ env });
  return shareDocumentAnswerSchema.parse(await withTimeout(erp.shareDocument(secret, request), timeoutMs));
}

/** The name behind a RUC or DNI. Throws when the ERP does not answer in time. */
export async function findErpCustomerName(
  { env }: Pick<ProviderContext, "env">,
  request: CustomerNameRequest,
  timeoutMs: number,
): Promise<CustomerNameAnswer> {
  const { erp, secret } = openErp({ env });
  return customerNameAnswerSchema.parse(await withTimeout(erp.customerName(secret, request), timeoutMs));
}

async function readPage(context: ProviderContext, cursor: string | null) {
  const { erp, secret } = openErp(context);
  const { tenantId } = context;
  const answer = await withTimeout(erp.changes(secret, { tenantId, cursor, limit: PAGE_SIZE }), PAGE_TIMEOUT_MS);
  const message = parseMessage(answer);
  if (message.type !== "catalog.changes" || message.tenantId !== tenantId) {
    throw new Error("The ERP answered something else");
  }
  return message.data;
}

/** Everything that changed after `start`. A product that changes meanwhile comes twice: the last one counts. */
async function readChanges(context: ProviderContext, start: string | null) {
  const products = new Map<string, ProductInput>();
  let cursor = start;
  let resumeFrom: string | undefined;
  for (let pages = 0; pages < MAX_PAGES; pages++) {
    const page = await readPage(context, cursor);
    for (const item of page.products) products.set(item.id, toProductInput(item));
    resumeFrom ??= page.resumeFrom;
    if (!page.hasMore) return { products: [...products.values()], cursor: resumeFrom ?? page.cursor };
    if (page.cursor === cursor) throw new Error("The ERP sent the same page twice");
    cursor = page.cursor;
  }
  throw new Error("The ERP sent too many pages");
}

/** Products and sale prices of the ERP (`ErpCatalog` in apps/erp-api). */
export const erpCatalogProvider: CatalogProvider = {
  async fetchProducts(config, context) {
    return (await erpCatalogProvider.fetchChanges?.(config, context, null))?.products ?? [];
  },

  async fetchChanges(_config, context, cursor) {
    const changes = await readChanges(context, cursor).catch((error) => {
      if (error instanceof ProviderNotConfiguredError) throw error;
      // The panel only says that it failed. A wrong secret, for example, is seen here.
      console.error("The ERP did not give its catalog", { tenantId: context.tenantId, error });
      throw new SourceError("El ERP no respondió. Inténtalo de nuevo en un momento.", { cause: error });
    });
    // The ERP deletes nothing, so an empty catalog is a mistake that would empty the registers too.
    if (cursor === null && !changes.products.some((product) => product.active)) {
      throw new SourceError("El ERP no tiene productos con precio para vender. Regístralos primero.");
    }
    return changes;
  },
};
