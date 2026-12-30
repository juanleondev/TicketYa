import { isoDateTimeSchema, pageInfoSchema, pageQuerySchema, paymentMethodKindSchema } from "@ticketya/shared";
import { z } from "zod";
import { daySchema } from "./fields";
import { SALES_DOCUMENT_STATUSES, SALES_DOCUMENT_TYPES } from "./sales-documents";

const uuid = z.uuid().toLowerCase();

/** The same as in the table; the web app imports this file, which cannot bring the database with it. */
export const REGISTER_SALE_STATUSES = [
  "awaiting_sale",
  "waiting",
  "to_invoice",
  "invoiced",
  "void_pending",
  "voided",
] as const;
export const REGISTER_SALE_WAITING_REASONS = ["no_branch"] as const;
export const REGISTER_SALE_DOCUMENT_PROBLEMS = ["customer", "amounts", "other", "document"] as const;
export const REGISTER_SALE_PROBLEMS = ["free_text", "other_catalog", "unknown_product"] as const;

export const registerSaleListQuerySchema = pageQuerySchema
  .extend({
    branchId: uuid.optional(),
    status: z.enum(REGISTER_SALE_STATUSES).optional(),
    /** `NV01` or `NV01-12`, of the sale note. */
    number: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9]{2,8}(-\d{1,9})?$/)
      .optional(),
    /** Days of the sale, both included. */
    from: daySchema.optional(),
    to: daySchema.optional(),
    /** Whether a line has a `problem`. Never those of a void sale: nothing is left to solve. */
    needsReview: z.enum(["true", "false"]).optional(),
    /**
     * `true`: the customer asked for a document, and the sale only lacks it. One without a branch waits for that first.
     * Also a void one that needs someone: its document, or its credit note, is stuck.
     */
    awaitingDocument: z.enum(["true", "false"]).optional(),
  })
  .refine(({ from, to }) => !from || !to || from <= to, { path: ["to"] });
export type RegisterSaleListQuery = z.infer<typeof registerSaleListQuerySchema>;

export const registerSaleSummarySchema = z.object({
  id: z.uuid(),
  /** Id in TicketYa. */
  saleNoteId: z.uuid(),
  series: z.string(),
  number: z.number().int(),
  store: z.object({ id: z.string(), name: z.string() }),
  /** Null until its store is linked to one. */
  branchId: z.uuid().nullable(),
  status: z.enum(REGISTER_SALE_STATUSES),
  /** Only with status `waiting`. */
  waitingReason: z.enum(REGISTER_SALE_WAITING_REASONS).nullable(),
  /** Null, as `total`, while only its void has come. */
  soldAt: isoDateTimeSchema.nullable(),
  receivedAt: isoDateTimeSchema,
  /** What the customer paid, in soles. */
  total: z.string().nullable(),
  requestedDocument: z.enum(["boleta", "factura"]).nullable(),
  /** The document it has. */
  document: z
    .object({
      id: z.uuid(),
      type: z.enum(SALES_DOCUMENT_TYPES),
      series: z.string(),
      number: z.number().int(),
      status: z.enum(SALES_DOCUMENT_STATUSES),
    })
    .nullable(),
  /**
   * Why the one they asked for was not issued, or with status `void_pending`, why its credit note was not. `other` is
   * tried again by itself; the rest wait for someone. `document`: SUNAT did not take the one it had, or it was voided.
   */
  documentProblem: z.object({ code: z.enum(REGISTER_SALE_DOCUMENT_PROBLEMS), message: z.string() }).nullable(),
  needsReview: z.boolean(),
  void: z.object({ at: isoDateTimeSchema, reason: z.string(), by: z.string().nullable() }).nullable(),
});
export type RegisterSaleSummary = z.infer<typeof registerSaleSummarySchema>;
export const registerSalesResponseSchema = pageInfoSchema.extend({ sales: z.array(registerSaleSummarySchema) });
export type RegisterSalesResponse = z.infer<typeof registerSalesResponseSchema>;

export const registerSaleSchema = registerSaleSummarySchema.extend({
  /** On the whole sale, on top of those of its lines. */
  discount: z.string().nullable(),
  pricesIncludeIgv: z.boolean().nullable(),
  register: z.string().nullable(),
  seller: z.string().nullable(),
  /** As the seller typed it: nobody checked it. */
  customer: z
    .object({ docType: z.string().nullable(), docNumber: z.string().nullable(), name: z.string().nullable() })
    .nullable(),
  note: z.string().nullable(),
  items: z.array(
    z.object({
      id: z.uuid(),
      /** The one it was sold as, or linked to later. */
      productId: z.uuid().nullable(),
      /** Why the line moved no stock. A service moves none either, but is not a problem. */
      problem: z.enum(REGISTER_SALE_PROBLEMS).nullable(),
      description: z.string(),
      quantity: z.string(),
      unitPrice: z.string(),
      discount: z.string(),
      total: z.string(),
    }),
  ),
  payments: z.array(
    z.object({
      kind: paymentMethodKindSchema,
      methodName: z.string(),
      amount: z.string(),
      reference: z.string().nullable(),
    }),
  ),
});
export type RegisterSale = z.infer<typeof registerSaleSchema>;
export const registerSaleResponseSchema = z.object({ sale: registerSaleSchema });
export type RegisterSaleResponse = z.infer<typeof registerSaleResponseSchema>;

/** Empty, it issues what the customer asked for with what the seller typed. */
export const invoiceRegisterSaleRequestSchema = z.strictObject({
  type: z.enum(SALES_DOCUMENT_TYPES).optional(),
  /** Instead of the one the seller typed. Null: a boleta without a customer. */
  customerId: uuid.nullable().optional(),
});
export type InvoiceRegisterSaleRequest = z.infer<typeof invoiceRegisterSaleRequestSchema>;
