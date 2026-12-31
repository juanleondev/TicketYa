import type { Role } from "@ticketya/erp-db/roles";
import { isoDateTimeSchema, pageInfoSchema, pageQuerySchema } from "@ticketya/shared";
import { z } from "zod";
import { changesOf, cleanText, listQuerySchema } from "./fields";
import { brandSchema, familySchema, unitSchema } from "./product-catalogs";

const uuid = z.uuid().toLowerCase();
/** An empty field of a form is null. */
const codeSchema = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? null : value),
  cleanText(64).nullable(),
);
/** Soles with IGV, as text: `"12.50"`. The register charges it, so it has 2 decimals at most. */
const priceSchema = z
  .string()
  .regex(/^\d{1,9}(\.\d{1,2})?$/)
  .refine((value) => Number(value) > 0)
  .nullable();

export const IGV_TYPES = ["taxed", "exempt", "unaffected"] as const;
/** Who sees what the products cost. For the others the fields are missing. The owner always may. */
export const COST_ROLES: readonly Role[] = ["owner", "accountant"];

const productFields = z.strictObject({
  /** Description, as documents print it. */
  name: cleanText(300),
  /** Commercial code. Unique among active products, like the barcode. */
  sku: codeSchema,
  previousCode: codeSchema,
  barcode: codeSchema,
  familyId: uuid.nullable(),
  /** On its own it also sets the family. */
  groupId: uuid.nullable(),
  brandId: uuid.nullable(),
  unitId: uuid,
  igvType: z.enum(IGV_TYPES),
  /** Null: the price is agreed in each sale. */
  listPrice: priceSchema,
  minPrice: priceSchema,
  supplierId: uuid.nullable(),
  /** SUNAT Catalog 25. SUNAT rejects documents with a code that is not in it, and accepts them without one. */
  sunatCode: z
    .string()
    .regex(/^\d{8}$/)
    .nullable(),
});

// Strict: the internal code and the cost are never typed, and ignoring them would look like they were saved.
export const createProductRequestSchema = productFields.partial().required({ name: true, unitId: true });
export type CreateProductRequest = z.infer<typeof createProductRequestSchema>;

export const updateProductRequestSchema = changesOf(productFields.extend({ active: z.boolean() }));
export type UpdateProductRequest = z.infer<typeof updateProductRequestSchema>;

/** How many products one request may change: they are saved, or not, all together. */
export const MAX_PRICE_CHANGES = 1000;

const pricesSchema = z.strictObject({ listPrice: priceSchema, minPrice: priceSchema });
/**
 * The exact prices the user saw and accepted, not the rule they come from: what is saved is what was on
 * the screen, also if the catalog changed meanwhile. `before` tells whether they are still the current ones.
 */
export const changePricesRequestSchema = z.strictObject({
  products: z
    .array(z.strictObject({ id: uuid, before: pricesSchema, after: pricesSchema }))
    .min(1)
    .max(MAX_PRICE_CHANGES)
    .refine((products) => new Set(products.map(({ id }) => id)).size === products.length),
});
export type ChangePricesRequest = z.infer<typeof changePricesRequestSchema>;

export const productListQuerySchema = pageQuerySchema.extend({
  ...listQuerySchema.shape,
  /** Words, or parts of them, of the description, the brand and any code. An exact code comes first. */
  q: z.string().trim().max(100).optional(),
  familyId: uuid.optional(),
  groupId: uuid.optional(),
  brandId: uuid.optional(),
  supplierId: uuid.optional(),
});
export type ProductListQuery = z.infer<typeof productListQuerySchema>;

const costSchema = z.string().nullable().optional();
export const productSchema = z.object({
  id: z.uuid(),
  /** Internal code, 6 digits or more. */
  code: z.string(),
  sku: z.string().nullable(),
  previousCode: z.string().nullable(),
  barcode: z.string().nullable(),
  name: z.string(),
  family: familySchema.nullable(),
  group: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  brand: brandSchema.nullable(),
  unit: unitSchema,
  igvType: z.enum(IGV_TYPES),
  listPrice: z.string().nullable(),
  minPrice: z.string().nullable(),
  supplier: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  sunatCode: z.string().nullable(),
  active: z.boolean(),
  /** Without IGV, 7 decimals. Only for `COST_ROLES`. */
  lastCostPen: costSchema,
  lastCostUsd: costSchema,
  /** The IGV paid on top of that cost, in percent: `18.00`, or `0` when that purchase had none. */
  lastCostIgvRate: costSchema,
  /** Set when it was deleted: it is still found by id, for the history. */
  deletedAt: isoDateTimeSchema.nullable(),
});
export type Product = z.infer<typeof productSchema>;

export const productResponseSchema = z.object({ product: productSchema });
export type ProductResponse = z.infer<typeof productResponseSchema>;
export const changePricesResponseSchema = z.object({ updated: z.number().int() });
export type ChangePricesResponse = z.infer<typeof changePricesResponseSchema>;
export const productsResponseSchema = pageInfoSchema.extend({ products: z.array(productSchema) });
export type ProductsResponse = z.infer<typeof productsResponseSchema>;
