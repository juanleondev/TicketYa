/**
 * Catalog, from the ERP to TicketYa. TicketYa asks for it, so there are also
 * request schemas. There is no cost field on purpose: costs never reach the register.
 */
import { z } from "zod";
import { centsSchema, idSchema, timestampSchema } from "./fields";

/** Stock of one branch, added over its warehouses. Negative when the register sold more than was counted. */
export const branchStockSchema = z.object({
  /** ERP branch id. */
  branchId: z.uuid(),
  branchName: z.string().min(1).max(200),
  /** TicketYa store linked to the branch; null while the branch has none. */
  storeId: idSchema.nullable(),
  /** In the product's `unit`, at most 4 decimals. */
  quantity: z.number().multipleOf(0.0001),
});
export type BranchStock = z.infer<typeof branchStockSchema>;

/**
 * Text limits are those of TicketYa's `productInputSchema`, so every product can
 * be stored there. The ERP must apply them when a product is saved: one that does
 * not fit would stop its whole page.
 */
export const catalogProductSchema = z.object({
  /** ERP product id: TicketYa's `product.externalId`. */
  id: z.uuid(),
  sku: z.string().max(64).nullable(),
  barcode: z.string().max(64).nullable(),
  /** Second code, e.g. the supplier's. Searchable at the register. */
  alias: z.string().max(64).nullable(),
  name: z.string().min(1).max(300),
  description: z.string().max(2000).nullable(),
  brand: z.string().max(120).nullable(),
  category: z.string().max(120).nullable(),
  unit: z.string().max(32).nullable(),
  /** What the register charges, in soles. The same in every branch. */
  salePrice: centsSchema,
  /** Original price in US cents when the product is priced in dollars. */
  salePriceUsd: centsSchema.nullable(),
  /** False when the product is no longer sold or was soft-deleted. */
  active: z.boolean(),
  /**
   * Every active branch, also with 0. Empty when it is not known: for services, for a product that never had
   * a movement, and always in `catalog.changes`, because a movement of stock is not a change of the product.
   */
  stock: z.array(branchStockSchema),
  /** Last change of the product or its price. */
  updatedAt: timestampSchema,
});
export type CatalogProduct = z.infer<typeof catalogProductSchema>;

/** Changes since `cursor`, oldest first. A null cursor starts from the beginning (the nightly full copy). */
export const catalogChangesRequestSchema = z.object({
  tenantId: idSchema,
  cursor: z.string().min(1).max(200).nullable(),
  limit: z.number().int().min(1).max(500),
});
export type CatalogChangesRequest = z.infer<typeof catalogChangesRequestSchema>;

/** Current data of some products, e.g. the one opened at the register. */
export const catalogLookupRequestSchema = z.object({
  tenantId: idSchema,
  productIds: z.array(z.uuid()).min(1).max(50),
});
export type CatalogLookupRequest = z.infer<typeof catalogLookupRequestSchema>;

/** `catalog.changes` v1: one page of changes. */
export const catalogChangesV1Schema = z.object({
  products: z.array(catalogProductSchema).max(500),
  /** Opaque: store it and send it back in the next request. Without changes, the one of the request, or a starting one such as `0`. */
  cursor: z.string().min(1).max(200),
  hasMore: z.boolean(),
  /**
   * Keep this one instead of `cursor` for the next time, because an older change may still be on its way.
   * It repeats some products. When several pages have it, the first one counts.
   */
  resumeFrom: z.string().min(1).max(200).optional(),
});
export type CatalogChangesV1 = z.infer<typeof catalogChangesV1Schema>;

/** `catalog.lookup` v1: unknown products are left out. */
export const catalogLookupV1Schema = z.object({ products: z.array(catalogProductSchema).max(50) });
export type CatalogLookupV1 = z.infer<typeof catalogLookupV1Schema>;
