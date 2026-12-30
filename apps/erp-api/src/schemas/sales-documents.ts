import { decimal } from "@ticketya/erp-db/decimal";
import {
  isoDateTimeSchema,
  limaDateSchema,
  pageInfoSchema,
  pageQuerySchema,
  paymentMethodKindSchema,
} from "@ticketya/shared";
import { z } from "zod";
import { cleanText, daySchema } from "./fields";
import { SUNAT_UNITS } from "./product-catalogs";
import { IGV_TYPES } from "./products";

const uuid = z.uuid().toLowerCase();
export const positive = (format: RegExp) =>
  z
    .string()
    // Aborts, because `decimal` throws on what is not a number.
    .regex(format, { abort: true })
    .refine((value) => decimal(value).gt("0"));

export const SALES_DOCUMENT_TYPES = ["factura", "boleta"] as const;
export const CURRENCIES = ["PEN", "USD"] as const;
/** Those of the register, and what the customer paid to SUNAT in the seller's name. */
export const collectionMethodSchema = z.enum([...paymentMethodKindSchema.options, "retention"]);
/** Soles. Above it, SUNAT wants to know who bought (R8 of docs/erp/einvoicing.md). */
export const ANONYMOUS_LIMIT = "700";
/** The same as in the table; the web app imports this file, which cannot bring the database with it. */
export const SALES_DOCUMENT_STATUSES = [
  "pending",
  "sending",
  "processing",
  "unknown",
  "needs_fix",
  "conflict",
  "accepted",
  "rejected",
  "expired",
  "cancelled",
  "superseded",
  "voided",
] as const;
/** They have no value for SUNAT, so they are not sales. What was owed stays owed until something replaces or reverses it. */
export const INVALID_STATUSES = [
  "rejected",
  "expired",
  "cancelled",
  "superseded",
  "voided",
] as const satisfies readonly (typeof SALES_DOCUMENT_STATUSES)[number][];
export const SALES_VOID_STATUSES = [
  "pending",
  "sending",
  "processing",
  "unknown",
  "needs_fix",
  "done",
  "refused",
  "late",
] as const;
/** Those of a sale, and their credit notes. */
export const ALL_DOCUMENT_TYPES = [...SALES_DOCUMENT_TYPES, "factura_credit_note", "boleta_credit_note"] as const;

/**
 * Why a credit note is issued: the codes of SUNAT's catalog 09 that the ERP can issue. The wrong RUC (02) is
 * not one yet: it has a deadline in business days, which nothing checks. `credits` is all
 * of the document, a quantity of some lines, or an amount of some lines. `goods` says if they may come
 * back: whoever issues it always confirms it.
 */
export const CREDIT_NOTE_REASONS = {
  "01": { name: "Anulación de la operación", credits: "all", goods: true },
  "05": { name: "Descuento por ítem", credits: "amount", goods: false },
  "06": { name: "Devolución total", credits: "all", goods: true },
  "07": { name: "Devolución por ítem", credits: "quantity", goods: true },
  "09": { name: "Disminución en el valor", credits: "amount", goods: false },
} as const;
export type CreditNoteReason = keyof typeof CREDIT_NOTE_REASONS;
const REASON_CODES = Object.keys(CREDIT_NOTE_REASONS) as CreditNoteReason[];

const PAYMENT_CONDITIONS = ["cash", "credit"] as const;
export const UNIT_CODES = Object.keys(SUNAT_UNITS) as (keyof typeof SUNAT_UNITS)[];

export const quantitySchema = positive(/^\d{1,7}(\.\d{1,4})?$/);
const lineRequestSchema = z
  .strictObject({
    /** Without one, the line is free text: it has IGV, moves no stock and is marked for review. */
    productId: uuid.optional(),
    /**
     * Instead of a product: a line of a despatch guide that SUNAT accepted, all of it or a part. Its goods left with
     * the guide, so they do not leave the stock again.
     */
    guide: z.strictObject({ id: uuid, position: z.number().int().positive() }).optional(),
    /** What the document prints. By default, the description of the product. */
    description: cleanText(500).optional(),
    /** Only for free text; units by default. A product has its own. */
    unit: z.enum(UNIT_CODES).optional(),
    quantity: quantitySchema,
    /** With IGV and in the currency of the document, as text: `"12.50"`. */
    unitPrice: positive(/^\d{1,9}(\.\d{1,7})?$/),
  })
  .superRefine((line, ctx) => {
    if (line.productId && line.guide) ctx.addIssue({ code: "custom", path: ["guide"] });
    const known = line.productId || line.guide;
    if (!known && !line.description) ctx.addIssue({ code: "custom", path: ["description"] });
    if (known && line.unit) ctx.addIssue({ code: "custom", path: ["unit"] });
  });

/** In a credit note, a line is named by its position in the document it credits. */
const position = z.number().int().positive();
const oncePerLine = (lines: { position: number }[]) =>
  new Set(lines.map((line) => line.position)).size === lines.length;

export const amountSchema = positive(/^\d{1,12}(\.\d{1,2})?$/);

/** All in the currency of the document. */
export const paymentRequestSchema = z.discriminatedUnion("condition", [
  z.strictObject({
    condition: z.literal("cash"),
    /** They add up to the total. When there is only one, its amount may be left out. */
    payments: z
      .array(
        z.strictObject({
          method: paymentMethodKindSchema,
          amount: amountSchema.optional(),
          /** Operation number. */
          reference: cleanText(100).optional(),
        }),
      )
      .min(1)
      .max(10)
      .superRefine((payments, ctx) => {
        if (payments.length === 1) return;
        for (const [index, { amount }] of payments.entries()) {
          if (amount === undefined) ctx.addIssue({ code: "custom", path: [index, "amount"] });
        }
      }),
  }),
  z
    .strictObject({
      condition: z.literal("credit"),
      /** Days to pay it all at once. By default, those of the customer, which are also the most allowed. */
      days: z.number().int().min(1).max(365).optional(),
      /** Instead of `days`: in order, adding up to the total. */
      instalments: z
        .array(z.strictObject({ amount: amountSchema, dueDate: daySchema }))
        .min(1)
        .max(36)
        .refine((rows) => rows.every((row, index) => index === 0 || (rows[index - 1]?.dueDate ?? "") < row.dueDate))
        .optional(),
    })
    .refine(({ days, instalments }) => !days || !instalments, { path: ["days"] }),
]);
export type PaymentRequest = z.infer<typeof paymentRequestSchema>;

// Strict: ignoring a field, such as a date or a number, would look like it was used.
export const issueSalesDocumentRequestSchema = z.strictObject({
  branchId: uuid,
  type: z.enum(SALES_DOCUMENT_TYPES),
  /** A factura always needs one. */
  customerId: uuid.nullable().default(null),
  currency: z.enum(CURRENCIES).default("PEN"),
  lines: z.array(lineRequestSchema).min(1).max(500),
  payment: paymentRequestSchema,
});
export type IssueSalesDocumentRequest = z.infer<typeof issueSalesDocumentRequestSchema>;

export const salesDocumentLineSchema = z.object({
  position: z.number().int(),
  productId: z.uuid().nullable(),
  code: z.string().nullable(),
  sunatCode: z.string().nullable(),
  description: z.string(),
  unitName: z.string(),
  unitSunatCode: z.string(),
  igvType: z.enum(IGV_TYPES),
  quantity: z.string(),
  /** With IGV. */
  unitPrice: z.string(),
  /** Without IGV. */
  unitValue: z.string(),
  /** Whole line: without IGV, its IGV, and both. */
  value: z.string(),
  igv: z.string(),
  total: z.string(),
});
export type SalesDocumentLine = z.infer<typeof salesDocumentLineSchema>;

export const salesVoidSchema = z.object({
  status: z.enum(SALES_VOID_STATUSES),
  reason: z.string(),
  goodsLeft: z.boolean(),
  requestedAt: isoDateTimeSchema,
});
export type SalesVoid = z.infer<typeof salesVoidSchema>;

export const salesDocumentSchema = z.object({
  id: z.uuid(),
  branchId: z.uuid(),
  type: z.enum(ALL_DOCUMENT_TYPES),
  series: z.string(),
  number: z.number().int(),
  /** Where it is with SUNAT. The states are in docs/erp/einvoicing.md. */
  status: z.enum(SALES_DOCUMENT_STATUSES),
  issuedAt: isoDateTimeSchema,
  /** In Lima. */
  issueDate: limaDateSchema,
  soldAt: isoDateTimeSchema,
  /** User id of who issued it, whose name is at `GET /users/names`; null when the system did. */
  issuedBy: z.string().nullable(),
  issuer: z.object({
    ruc: z.string(),
    name: z.string(),
    address: z.string().nullable(),
    ubigeo: z.string().nullable(),
    establishmentCode: z.string(),
  }),
  /** As they were when it was issued. */
  customer: z
    .object({
      id: z.uuid(),
      docType: z.enum(["ruc", "dni", "ce", "passport"]),
      docNumber: z.string(),
      name: z.string(),
      address: z.string().nullable(),
    })
    .nullable(),
  currency: z.enum(CURRENCIES),
  exchangeRate: z.string().nullable(),
  igvPercentage: z.string(),
  taxed: z.string(),
  exempt: z.string(),
  unaffected: z.string(),
  igv: z.string(),
  total: z.string(),
  /** It has free-text lines. */
  needsReview: z.boolean(),
  lines: z.array(salesDocumentLineSchema),
  /** The despatch guides it invoices. */
  guides: z.array(z.object({ id: z.uuid(), series: z.string(), number: z.number().int() })),
  /** Of a credit note: what it credits and why. Null in a sale. */
  credits: z
    .object({
      id: z.uuid(),
      series: z.string(),
      number: z.number().int(),
      reasonCode: z.string(),
      reason: z.string(),
      returnsGoods: z.boolean(),
    })
    .nullable(),
  /** The last time somebody asked to void it. */
  void: salesVoidSchema.nullable(),
  /** Of a sale. Null in a credit note, which is not paid. */
  payment: z
    .object({
      condition: z.enum(PAYMENT_CONDITIONS),
      paid: z.string(),
      /** What its credit notes, or undoing the sale, took off the debt. */
      credited: z.string(),
      /** What is still owed. */
      balance: z.string(),
      dueDate: limaDateSchema,
      /** Already paid and then credited: money of the customer. `GET /refunds/pending` says what is still to give back. */
      toReturn: z.string(),
      /** Of the first instalment that is not paid in full. Null when nothing is owed. */
      nextDueDate: limaDateSchema.nullable(),
      /** Of a credit sale. */
      instalments: z.array(z.object({ amount: z.string(), dueDate: limaDateSchema })),
      payments: z.array(
        z.object({
          method: collectionMethodSchema,
          amount: z.string(),
          reference: z.string().nullable(),
          paidAt: isoDateTimeSchema,
          /** The collection it came in, when it was not paid with the sale. */
          collectionId: z.uuid().nullable(),
        }),
      ),
    })
    .nullable(),
});
export type SalesDocument = z.infer<typeof salesDocumentSchema>;

export const issueSalesDocumentResponseSchema = z.object({
  document: salesDocumentSchema,
  /** Products left below zero by this sale, to warn the user. */
  shortages: z.array(z.object({ productId: z.uuid(), warehouseId: z.uuid(), balance: z.string() })),
  /** In dollars, when the exchange rate is not the one of the day. */
  notice: z.string().nullable(),
});
export type IssueSalesDocumentResponse = z.infer<typeof issueSalesDocumentResponseSchema>;

export const voidSalesDocumentRequestSchema = z.strictObject({
  /** SUNAT reads it. */
  reason: cleanText(100).pipe(z.string().min(3)),
  /** The customer never got it: otherwise only a credit note is allowed. Somebody must have said it. */
  notDelivered: z.literal(true),
  /** Whether the goods left the warehouse, and are back by now. It tells what a count made since the sale saw. */
  goodsLeft: z.boolean(),
});
export type VoidSalesDocumentRequest = z.infer<typeof voidSalesDocumentRequestSchema>;
export type SalesVoidResponse = { void: SalesVoid };

const creditFields = {
  /** What the customer reads in it. */
  reason: cleanText(250),
  /** Whether the goods come back to the warehouse. Never assumed: somebody must have said it. */
  returnsGoods: z.boolean(),
};
const codesThat = <T extends string>(credits: T) =>
  z.enum(REASON_CODES.filter((code) => CREDIT_NOTE_REASONS[code].credits === credits));
export const issueCreditNoteRequestSchema = z
  .discriminatedUnion("reasonCode", [
    z.strictObject({ reasonCode: codesThat("all"), ...creditFields }),
    z.strictObject({
      reasonCode: codesThat("quantity"),
      ...creditFields,
      lines: z
        .array(z.strictObject({ position, quantity: quantitySchema }))
        .min(1)
        .max(500)
        .refine(oncePerLine),
    }),
    z.strictObject({
      reasonCode: codesThat("amount"),
      ...creditFields,
      /** With IGV: how much less the line costs. */
      lines: z
        .array(z.strictObject({ position, amount: amountSchema }))
        .min(1)
        .max(500)
        .refine(oncePerLine),
    }),
  ])
  .refine(({ reasonCode, returnsGoods }) => !returnsGoods || CREDIT_NOTE_REASONS[reasonCode].goods, {
    path: ["returnsGoods"],
  });
export type IssueCreditNoteRequest = z.infer<typeof issueCreditNoteRequestSchema>;

/** What a new credit note of a document can take, without what the others took, and what it would change. */
export const creditableResponseSchema = z.object({
  /** Without other notes, so it can still be credited whole. */
  untouched: z.boolean(),
  /** The sale was void at the register, which gave the money back: none is left to return. */
  returnedAtRegister: z.boolean(),
  /** Of the notes that SUNAT has not answered yet: the debt does not count them. */
  pending: z.string(),
  lines: z.array(
    z.object({
      position: z.number().int(),
      quantity: z.string(),
      /** With IGV. */
      total: z.string(),
      /** Where the goods would come back, and what it has now. Null without stock: a service or free text. */
      stock: z.object({ warehouseId: z.uuid(), quantity: z.string() }).nullable(),
    }),
  ),
});
export type CreditableResponse = z.infer<typeof creditableResponseSchema>;

export const salesDocumentResponseSchema = z.object({ document: salesDocumentSchema });
export type SalesDocumentResponse = z.infer<typeof salesDocumentResponseSchema>;

const flag = z.enum(["true", "false"]).optional();
const filtersSchema = pageQuerySchema.extend({
  branchId: uuid.optional(),
  type: z.enum(ALL_DOCUMENT_TYPES).optional(),
  status: z.enum(SALES_DOCUMENT_STATUSES).optional(),
  customerId: uuid.optional(),
  /** The credit notes of a document. */
  affectedId: uuid.optional(),
  /** `F001` or `F001-12`. To search by customer, find them first: names never go in a URL. */
  number: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[FB][0-9A-Z]{3}(-\d{1,8})?$/)
    .optional(),
  /** Issue dates, both included. */
  from: daySchema.optional(),
  to: daySchema.optional(),
  /** Whether something is still owed. Credit notes are in neither. */
  unpaid: flag,
  needsReview: flag,
  issuedBy: z.string().min(1).max(128).optional(),
});
const inOrder = ({ from, to }: { from?: string; to?: string }) => !from || !to || from <= to;

export const salesDocumentListQuerySchema = filtersSchema.refine(inOrder, { path: ["to"] });

/** Sent in the body, never in the URL: Cloudflare logs URLs, and names and documents are personal data. */
export const searchSalesDocumentsRequestSchema = filtersSchema
  .extend({
    /** A number (`F001-12`, `F001` or `12`), or words of the name or the document of the customer. */
    q: z.string().trim().min(1).max(100).optional(),
  })
  .refine(inOrder, { path: ["to"] });
/** Both ways of asking: only a search has `q`. */
export type SalesDocumentListQuery = z.infer<typeof searchSalesDocumentsRequestSchema>;

/** A row of the list: the document without its lines, issuer or payments. */
export const salesDocumentSummarySchema = salesDocumentSchema
  .omit({ lines: true, issuer: true, void: true, payment: true, guides: true })
  .extend({
    payment: salesDocumentSchema.shape.payment
      .unwrap()
      .omit({ instalments: true, payments: true, toReturn: true })
      .nullable(),
  });
export type SalesDocumentSummary = z.infer<typeof salesDocumentSummarySchema>;
export const salesDocumentsResponseSchema = pageInfoSchema.extend({
  documents: z.array(salesDocumentSummarySchema),
  /**
   * Of every page, by currency. `documents` and `total` leave out those in `INVALID_STATUSES`, and credit
   * notes are taken off `total`.
   */
  totals: z.array(
    z.object({ currency: z.enum(CURRENCIES), documents: z.number().int(), total: z.string(), balance: z.string() }),
  ),
});
export type SalesDocumentsResponse = z.infer<typeof salesDocumentsResponseSchema>;
