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

/** What differs between a sale of TicketYa and the one of the ERP. A sale can have several. */
export const REGISTER_SALE_DIFFERENCES = [
  /** The ERP does not have it. */
  "not_arrived",
  /** Only the ERP has it. */
  "not_in_registers",
  /** Void in TicketYa, and not in the ERP. */
  "voided_in_registers",
  /** Void in the ERP, and not in TicketYa. */
  "voided_in_erp",
  /** The customer asked for a document, and it has none that is valid. */
  "no_document",
  /** Its total, or the one of its document, is another. */
  "other_total",
] as const;
export type RegisterSaleDifferenceKind = (typeof REGISTER_SALE_DIFFERENCES)[number];
export const MAX_DIFFERENCE_DAYS = 31;

export const registerSaleDifferencesQuerySchema = z
  .object({
    branchId: uuid.optional(),
    /** Days of the sale, both included. Without them, the last 7; without `to`, until today. */
    from: daySchema.optional(),
    to: daySchema.optional(),
  })
  .refine(({ from, to }) => !from || !to || from <= to, { path: ["to"] });
export type RegisterSaleDifferencesQuery = z.infer<typeof registerSaleDifferencesQuerySchema>;

export const registerSaleDifferenceSchema = z.object({
  kind: z.enum(REGISTER_SALE_DIFFERENCES),
  saleNoteId: z.string(),
  /** Null when the ERP does not have it. */
  registerSaleId: z.uuid().nullable(),
  series: z.string(),
  number: z.number().int(),
  store: z.object({ id: z.string(), name: z.string() }),
  branchId: z.uuid().nullable(),
  soldAt: isoDateTimeSchema.nullable(),
  /** In soles. Null when that side does not have it. */
  registerTotal: z.string().nullable(),
  erpTotal: z.string().nullable(),
  /** Of a sale or a void that did not arrive: where it is. `confirmed`: the ERP had it once, and does not have it now. */
  delivery: z.enum(["pending", "review", "confirmed"]).nullable(),
  /** What is known about why there is no document. */
  problem: z.string().nullable(),
  document: registerSaleSummarySchema.shape.document.unwrap().extend({ total: z.string() }).nullable(),
});
export type RegisterSaleDifference = z.infer<typeof registerSaleDifferenceSchema>;

const side = z.object({ sales: z.number().int(), total: z.string() });
export const registerSaleDaySchema = z.object({
  day: z.string(),
  /** Without the void ones. */
  registers: side,
  erp: side,
  /** Sales with some difference. */
  differences: z.number().int(),
  /** Sales that only one side counts because they, or their void, are still on their way. */
  inProgress: z.number().int(),
});
export type RegisterSaleDay = z.infer<typeof registerSaleDaySchema>;
export const registerSaleDifferencesResponseSchema = z.object({
  from: z.string(),
  to: z.string(),
  /** Newest first, only those with sales. */
  days: z.array(registerSaleDaySchema),
  /** Newest first. */
  differences: z.array(registerSaleDifferenceSchema),
  /** With a branch chosen, for who reads them all: sales with differences whose store has no branch, not in the rest. */
  withoutBranch: z.number().int(),
});
export type RegisterSaleDifferencesResponse = z.infer<typeof registerSaleDifferencesResponseSchema>;
