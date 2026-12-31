import { STOCK_REASONS, STOCK_SOURCES } from "@ticketya/erp-db/stock";
import { isoDateTimeSchema, pageInfoSchema, pageQuerySchema } from "@ticketya/shared";
import { z } from "zod";
import { daySchema } from "./fields";
import { unitSchema } from "./product-catalogs";
import { productListQuerySchema } from "./products";

const uuid = z.uuid().toLowerCase();

export const stockQuerySchema = productListQuerySchema.omit({ includeInactive: true }).extend({
  /** What a barcode reader read: only the products with exactly this code, whichever of theirs it is. */
  code: z.string().trim().min(1).max(100).optional(),
  /** Only what is there. Any branch: everyone may know where there is stock. */
  branchId: uuid.optional(),
  warehouseId: uuid.optional(),
  /** `negative` in any of its warehouses, though others have more; the rest, by the quantity of the answer. */
  level: z.enum(["positive", "zero", "negative"]).optional(),
});
export type StockQuery = z.infer<typeof stockQuerySchema>;

const productStockSchema = z.object({
  product: z.object({
    id: z.uuid(),
    code: z.string(),
    sku: z.string().nullable(),
    name: z.string(),
    active: z.boolean(),
    unit: unitSchema,
    /** Set when it was deleted: a late sale may still have moved it. */
    deletedAt: isoDateTimeSchema.nullable(),
  }),
  /** The sum of `warehouses`, 4 decimals. */
  quantity: z.string(),
  /** Those where it ever moved, closed ones included. Their names are at `GET /warehouses`. */
  warehouses: z.array(z.object({ warehouseId: z.uuid(), branchId: z.uuid(), quantity: z.string() })),
});
export type ProductStock = z.infer<typeof productStockSchema>;

export const stockResponseSchema = productStockSchema;
export type StockResponse = z.infer<typeof stockResponseSchema>;
export const stockListResponseSchema = pageInfoSchema.extend({ stock: z.array(productStockSchema) });
export type StockListResponse = z.infer<typeof stockListResponseSchema>;

export const stockMovementsQuerySchema = pageQuerySchema
  .extend({
    productId: uuid.optional(),
    branchId: uuid.optional(),
    warehouseId: uuid.optional(),
    /** Id of the document that moved it. */
    sourceId: uuid.optional(),
    /** Lima days it was recorded, both included. */
    from: daySchema.optional(),
    to: daySchema.optional(),
  })
  .refine(({ from, to }) => !from || !to || from <= to, { path: ["to"] });
export type StockMovementsQuery = z.infer<typeof stockMovementsQuerySchema>;

export const stockMovementsResponseSchema = pageInfoSchema.extend({
  movements: z.array(
    z.object({
      id: z.uuid(),
      product: z.object({ id: z.uuid(), code: z.string(), sku: z.string().nullable(), name: z.string() }),
      branchId: z.uuid(),
      warehouseId: z.uuid(),
      /** Positive when it came in, negative when it went out. */
      quantity: z.string(),
      /** What was left of the product in the warehouse. */
      balance: z.string(),
      /** As it was named then. */
      unit: z.object({ name: z.string(), sunatCode: z.string() }),
      reason: z.enum(STOCK_REASONS),
      /** The document that moved it. */
      source: z.object({
        type: z.enum(STOCK_SOURCES),
        id: z.string(),
        line: z.string(),
        /** What people call it, for those that have a number. */
        document: z.object({ type: z.string(), series: z.string().nullable(), number: z.string() }).nullable(),
      }),
      /** The movement this one undoes. */
      reversesId: z.uuid().nullable(),
      /** When the goods moved, which may be before `createdAt`. */
      occurredAt: isoDateTimeSchema,
      createdAt: isoDateTimeSchema,
      /** Null when the system did it. */
      userId: z.string().nullable(),
      /** Soles without IGV, 7 decimals. Only for `COST_ROLES`. */
      unitCost: z.string().nullable().optional(),
      /** The IGV paid on top of it, in percent: `18.00`, or `0`. Null when no purchase has that cost. */
      unitCostIgvRate: z.string().nullable().optional(),
    }),
  ),
});
export type StockMovementsResponse = z.infer<typeof stockMovementsResponseSchema>;
