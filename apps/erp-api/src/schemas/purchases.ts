import { type DecimalInput, decimal, sum, toAmount } from "@ticketya/erp-db/decimal";
import {
  isoDateTimeSchema,
  limaDateSchema,
  pageInfoSchema,
  pageQuerySchema,
  paymentMethodKindSchema,
} from "@ticketya/shared";
import { z } from "zod";
import { exchangeRateValueSchema } from "./exchange-rates";
import { cleanText, countedAnswer } from "./fields";
import { IGV_TYPES } from "./products";
import { amountSchema as positiveAmountSchema } from "./sales-documents";

const uuid = z.uuid().toLowerCase();
/** A day typed for a document. Years typed with two digits arrive as 0026. */
export const typedDaySchema = limaDateSchema.refine((day) => day >= "2000" && day < "2100");
const numeric = (pattern: RegExp) => z.string().regex(pattern, { abort: true });
/** More than zero, 4 decimals at most. */
export const quantitySchema = numeric(/^\d{1,7}(\.\d{1,4})?$/).refine((value) => decimal(value).gt("0"));
/** Zero for what the supplier gave for free. */
const costSchema = numeric(/^\d{1,9}(\.\d{1,7})?$/);

const amountSchema = numeric(/^\d{1,9}(\.\d{1,2})?$/);

export const purchaseStatusSchema = z.enum(["draft", "registered", "void"]);
export const purchaseDocumentTypeSchema = z.enum(["factura", "boleta", "other"]);
export const currencySchema = z.enum(["PEN", "USD"]);

/**
 * Series and number of a supplier's document, always written the same way: "f001" and "00012" are "F001"
 * and "12". Otherwise a repeated document would not be found.
 */
export const supplierSeriesSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{1,10}$/)
  .transform((value) => (/^\d+$/.test(value) ? value.replace(/^0+(?=\d)/, "").padStart(4, "0") : value));
export const supplierNumberSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]([A-Z0-9-]{0,18}[A-Z0-9])?$/)
  .transform((value) => (/^\d+$/.test(value) ? value.replace(/^0+(?=\d)/, "") : value));

/**
 * What someone types to find a document, read in every way it can be: `F001-00012` is series and number,
 * but another supplier may number its own `001-00012` without a series.
 */
export const documentSearchSchema = z.string().transform((text, ctx) => {
  const typed = text.replace(/\s/g, "");
  const found: { series?: string; number: string }[] = [];
  const whole = supplierNumberSchema.safeParse(typed);
  if (whole.success) found.push({ number: whole.data });
  const [, before, after] = /^([^-]+)-(.+)$/.exec(typed) ?? [];
  const series = supplierSeriesSchema.safeParse(before);
  const number = supplierNumberSchema.safeParse(after);
  if (series.success && number.success) found.push({ series: series.data, number: number.data });
  if (found.length === 0) ctx.addIssue({ code: "custom", message: "No document has this number" });
  return found;
});

/** Suppliers round in other ways, such as taking the IGV out of prices that include it. */
export const IGV_TOLERANCE = "0.05";

const purchaseLineRequestSchema = z.strictObject({
  productId: uuid,
  quantity: quantitySchema,
  /** As in the document: in its currency, without IGV and before its discount. */
  unitCost: costSchema.nullable().default(null),
  /** By default the one of the product, or `unaffected` in an `other` document. */
  igvType: z.enum(IGV_TYPES).nullable().default(null),
});

/** What a draft may leave for later. */
const REQUIRED = ["supplierId", "number", "issueDate"] as const;

export const supplierPaymentWaySchema = z.strictObject({
  method: paymentMethodKindSchema,
  /** Number of the operation or the check, and the bank. */
  reference: cleanText(100).nullable().default(null),
});
export type PurchasePayment = z.infer<typeof supplierPaymentWaySchema>;

export const supplierRefundRequestSchema = supplierPaymentWaySchema.extend({
  /** In the currency of the purchase, as text: `"12.50"`. Never more than what the supplier owes for it. */
  amount: positiveAmountSchema,
  /** Day in Lima when the money came in. Today by default. */
  refundedDate: typedDaySchema.optional(),
});
export type SupplierRefundRequest = z.infer<typeof supplierRefundRequestSchema>;
export const supplierRefundParamSchema = z.object({ id: uuid, refundId: uuid });
export const supplierRefundSchema = z.object({
  id: z.uuid(),
  amount: z.string(),
  method: supplierPaymentWaySchema.shape.method,
  reference: z.string().nullable(),
  refundedDate: limaDateSchema,
  createdAt: isoDateTimeSchema,
  /** With a date, it no longer counts. */
  voidedAt: isoDateTimeSchema.nullable(),
  voidReason: z.string().nullable(),
});
export type SupplierRefund = z.infer<typeof supplierRefundSchema>;

const savePurchaseFields = z.strictObject({
  /** `true` only keeps it to finish it later; `false` registers it, and then it cannot be changed. */
  draft: z.boolean(),
  /** Says the branch too. */
  warehouseId: uuid,
  supplierId: uuid.nullable().default(null),
  documentType: purchaseDocumentTypeSchema.default("factura"),
  series: supplierSeriesSchema.nullable().default(null),
  number: supplierNumberSchema.nullable().default(null),
  issueDate: typedDaySchema.nullable().default(null),
  /** When the goods came. Today by default. */
  receivedDate: typedDaySchema.nullable().default(null),
  /** Days to pay from the issue date. 0: cash. */
  paymentTermDays: z.number().int().min(0).max(365).default(0),
  /**
   * How a cash purchase was paid, all of it and on its issue date. Without it, it is owed until someone
   * records its payment. Only to register it: a draft does not keep it.
   */
  payment: supplierPaymentWaySchema.nullable().default(null),
  currency: currencySchema.default("PEN"),
  /** Soles per dollar, only in dollars. By default, the selling rate of the issue date. */
  exchangeRate: exchangeRateValueSchema.nullable().default(null),
  /** Of the whole document, without IGV and in its currency. */
  discount: amountSchema.default("0"),
  /** The one printed on the document, when it is not the calculated one: up to `IGV_TOLERANCE` away. */
  igv: amountSchema.nullable().default(null),
  lines: z.array(purchaseLineRequestSchema).max(300),
  /** Only to register it. */
  ...countedAnswer,
});

function checkPurchase(value: z.infer<typeof savePurchaseFields>, ctx: z.RefinementCtx) {
  const missing = (...path: (string | number)[]) => ctx.addIssue({ code: "custom", path, message: "Required" });
  if (value.exchangeRate !== null && value.currency === "PEN") missing("exchangeRate");
  if (value.draft) return;
  for (const field of REQUIRED) if (value[field] === null) missing(field);
  if (value.series === null && value.documentType !== "other") missing("series");
  if (value.payment && value.paymentTermDays > 0) missing("payment");
  if (value.lines.length === 0) missing("lines");
  for (const [index, line] of value.lines.entries()) {
    if (line.unitCost === null) missing("lines", index, "unitCost");
  }
}

/** Everything of the purchase, each time: what is missing becomes empty. */
export const savePurchaseRequestSchema = savePurchaseFields.superRefine(checkPurchase);
/** `updatedAt`: the one of the draft that was edited, to notice if someone else changed it. */
export const updatePurchaseRequestSchema = savePurchaseFields
  .extend({ updatedAt: isoDateTimeSchema })
  .superRefine(checkPurchase);
export type SavePurchaseRequest = z.infer<typeof savePurchaseRequestSchema>;

export const voidRequestSchema = z.strictObject({ reason: z.string().trim().min(3).max(300) });
export type VoidRequest = z.infer<typeof voidRequestSchema>;

interface AmountLine {
  quantity: DecimalInput;
  unitCost: DecimalInput;
  igvType: (typeof IGV_TYPES)[number];
}

/**
 * Amounts of a purchase. The discount is shared among the lines by their amount. Every sum is exact and
 * rounded once, at the end, like the supplier's document. Screens use it too, before saving.
 */
export function purchaseAmounts(lines: readonly AmountLine[], discount: DecimalInput, igvRate: DecimalInput) {
  const amountOf = (some: readonly AmountLine[]) =>
    sum(some.map(({ quantity, unitCost }) => decimal(quantity).times(decimal(unitCost))));
  const gross = amountOf(lines);
  const taxed = amountOf(lines.filter(({ igvType }) => igvType === "taxed"));
  // A discount of everything, as printed, is not exactly the sum: without this, a residue would be left as cost.
  const isEverything = decimal(discount).gt("0") && toAmount(gross.minus(decimal(discount))) === "0.00";
  const less = isEverything ? gross : decimal(discount);
  const base = toAmount(gross.minus(less));
  const taxableBase = gross.eq("0") ? "0.00" : toAmount(taxed.minus(less.times(taxed).div(gross)));
  const igv = toAmount(decimal(taxableBase).times(decimal(igvRate)).div("100"));
  return { base, taxableBase, igv, total: toAmount(decimal(base).plus(decimal(igv))), gross, less };
}

export const lowest = (a: DecimalInput, b: DecimalInput) => toAmount(decimal(a).lt(decimal(b)) ? a : b);

/**
 * What a supplier gives back for the units of `returned`: their share of the amounts of the purchase. The total
 * is rounded once, like price × units, and the base is what is left of it without the IGV. Screens use it too.
 */
export function returnedAmounts(
  purchase: { base: string; taxableBase: string; igv: string },
  lines: readonly (AmountLine & { returned: DecimalInput })[],
) {
  const share = (whole: string, some: typeof lines) => {
    const amountOf = (of: "quantity" | "returned") =>
      sum(some.map((line) => decimal(line[of]).times(decimal(line.unitCost))));
    const all = amountOf("quantity");
    return all.eq("0") ? decimal("0") : decimal(whole).times(amountOf("returned")).div(all);
  };
  const taxed = lines.filter(({ igvType }) => igvType === "taxed");
  const exactIgv = share(purchase.igv, taxed);
  const igv = toAmount(exactIgv);
  const total = toAmount(share(purchase.base, lines).plus(exactIgv));
  const base = toAmount(decimal(total).minus(decimal(igv)));
  const onlyTaxed = lines.every(({ igvType, returned }) => igvType === "taxed" || decimal(returned).eq("0"));
  return { base, taxableBase: onlyTaxed ? base : lowest(share(purchase.taxableBase, taxed), base), igv };
}

/** Goods returned to the supplier. Its currency and warehouse are those of the purchase. */
export const supplierCreditNoteRequestSchema = z.strictObject({
  /** Only what an `other` document returns may have none. */
  series: supplierSeriesSchema.nullable().default(null),
  number: supplierNumberSchema,
  issueDate: typedDaySchema,
  /** When the goods left. Today by default. */
  returnedDate: typedDaySchema.nullable().default(null),
  /** The ones printed on the note, when they are not the calculated ones: up to `IGV_TOLERANCE` away. */
  base: amountSchema.nullable().default(null),
  igv: amountSchema.nullable().default(null),
  ...countedAnswer,
  lines: z
    .array(z.strictObject({ purchaseLineId: uuid, quantity: quantitySchema }))
    .min(1)
    .max(300)
    .refine((lines) => new Set(lines.map((line) => line.purchaseLineId)).size === lines.length),
});
export type SupplierCreditNoteRequest = z.infer<typeof supplierCreditNoteRequestSchema>;
export const supplierCreditNoteParamSchema = z.object({ id: uuid, noteId: uuid });

/** Amounts are text, in the currency of the purchase. */
export const supplierCreditNoteSchema = z.object({
  id: z.uuid(),
  series: z.string().nullable(),
  number: z.string(),
  issueDate: limaDateSchema,
  returnedDate: limaDateSchema,
  base: z.string(),
  taxableBase: z.string(),
  igv: z.string(),
  total: z.string(),
  createdBy: z.string(),
  createdAt: isoDateTimeSchema,
  voidedAt: isoDateTimeSchema.nullable(),
  voidedBy: z.string().nullable(),
  voidReason: z.string().nullable(),
  lines: z.array(z.object({ purchaseLineId: z.uuid(), quantity: z.string() })),
});
export type SupplierCreditNote = z.infer<typeof supplierCreditNoteSchema>;

export const purchaseListQuerySchema = pageQuerySchema
  .extend({
    branchId: uuid.optional(),
    supplierId: uuid.optional(),
    status: purchaseStatusSchema.optional(),
    currency: currencySchema.optional(),
    /** Of the supplier's document, exactly: with its series, `F001-12`, or without it. */
    number: documentSearchSchema.optional(),
    /** Issue date, Lima days, both included. */
    from: limaDateSchema.optional(),
    to: limaDateSchema.optional(),
  })
  .refine(({ from, to }) => !from || !to || from <= to, { path: ["to"] });
export type PurchaseListQuery = z.infer<typeof purchaseListQuerySchema>;

/** Amounts are text, in `currency`. A draft has no totals, and `igv` only if it was typed. */
export const purchaseSummarySchema = z.object({
  id: z.uuid(),
  branchId: z.uuid(),
  warehouseId: z.uuid(),
  supplier: z.object({ id: z.uuid(), name: z.string(), docNumber: z.string() }).nullable(),
  status: purchaseStatusSchema,
  documentType: purchaseDocumentTypeSchema,
  series: z.string().nullable(),
  number: z.string().nullable(),
  issueDate: limaDateSchema.nullable(),
  receivedDate: limaDateSchema.nullable(),
  paymentTermDays: z.number().int(),
  currency: currencySchema,
  exchangeRate: z.string().nullable(),
  discount: z.string(),
  igvRate: z.string().nullable(),
  /** Without IGV, after the discount. */
  base: z.string().nullable(),
  /** The part of `base` that pays IGV. */
  taxableBase: z.string().nullable(),
  igv: z.string().nullable(),
  total: z.string().nullable(),
  createdBy: z.string(),
  createdAt: isoDateTimeSchema,
  /** Send it back to save a draft again. */
  updatedAt: isoDateTimeSchema,
  registeredAt: isoDateTimeSchema.nullable(),
  registeredBy: z.string().nullable(),
  voidedAt: isoDateTimeSchema.nullable(),
  voidedBy: z.string().nullable(),
  voidReason: z.string().nullable(),
  /** Set when a draft was deleted: it is still found by id. */
  deletedAt: isoDateTimeSchema.nullable(),
});
export type PurchaseSummary = z.infer<typeof purchaseSummarySchema>;

export const purchaseSchema = purchaseSummarySchema.extend({
  lines: z.array(
    z.object({
      id: z.uuid(),
      productId: z.uuid(),
      /** Internal code. The name and the unit are the ones it had when it was saved. */
      productCode: z.string(),
      productName: z.string(),
      unitName: z.string(),
      /** Null in a draft when nobody chose it. */
      igvType: z.enum(IGV_TYPES).nullable(),
      /** The IGV on top of its costs, in percent: `18.00`, or `0`. In a draft, the one it would have. */
      igvRate: z.string(),
      quantity: z.string(),
      /** Part of `quantity` that went back to the supplier. */
      returned: z.string(),
      unitCost: z.string().nullable(),
      /** What it really cost, after the discount. Null in a draft. */
      netCostPen: z.string().nullable(),
      /** Only of what was bought in dollars. */
      netCostUsd: z.string().nullable(),
    }),
  ),
  /** Oldest first, the void ones too. */
  creditNotes: z.array(supplierCreditNoteSchema),
  /** By the day they were paid, the void ones too. */
  payments: z.array(
    z.object({
      /** Of the payment, which may have paid other purchases too. */
      id: z.uuid(),
      method: supplierPaymentWaySchema.shape.method,
      reference: z.string().nullable(),
      paidDate: limaDateSchema,
      /** What it paid of this purchase. */
      amount: z.string(),
      voidedAt: isoDateTimeSchema.nullable(),
      voidReason: z.string().nullable(),
    }),
  ),
  /** Money that the supplier gave back, by its day, the void ones too. */
  refunds: z.array(supplierRefundSchema),
  /** What is owed for it. Null in a draft; 0 when it is void. Below zero, the supplier owes it. */
  payable: z.object({ id: z.uuid(), dueDate: limaDateSchema, amount: z.string(), balance: z.string() }).nullable(),
});
export type Purchase = z.infer<typeof purchaseSchema>;

export const purchaseResponseSchema = z.object({ purchase: purchaseSchema });
export type PurchaseResponse = z.infer<typeof purchaseResponseSchema>;
/** `notice` tells the user that the exchange rate is not of that day. */
export const savePurchaseResponseSchema = purchaseResponseSchema.extend({ notice: z.string().nullable() });
export type SavePurchaseResponse = z.infer<typeof savePurchaseResponseSchema>;
/** `shortages`: what was already sold, so its stock is now below zero. Also the answer about credit notes. */
export const voidPurchaseResponseSchema = purchaseResponseSchema.extend({
  shortages: z.array(z.object({ productId: z.uuid(), warehouseId: z.uuid(), balance: z.string() })),
});
export type VoidPurchaseResponse = z.infer<typeof voidPurchaseResponseSchema>;
export const purchasesResponseSchema = pageInfoSchema.extend({ purchases: z.array(purchaseSummarySchema) });
export type PurchasesResponse = z.infer<typeof purchasesResponseSchema>;

export const productPurchasesQuerySchema = pageQuerySchema.extend({ productId: uuid, branchId: uuid.optional() });
export type ProductPurchasesQuery = z.infer<typeof productPurchasesQuerySchema>;

/** Each time a product was bought: one for each line, so twice when a document repeats it. */
export const productPurchaseSchema = z.object({
  /** Of the line. */
  id: z.uuid(),
  purchase: purchaseSummarySchema
    .pick({ id: true, branchId: true, documentType: true, series: true, number: true, currency: true })
    .extend({ issueDate: limaDateSchema, supplier: purchaseSummarySchema.shape.supplier.unwrap() }),
  unitName: z.string(),
  quantity: z.string(),
  /** Part of `quantity` that went back to the supplier. */
  returned: z.string(),
  /** What was paid for each one: after the discount and with the IGV of its purchase, if it paid any. */
  costPen: z.string(),
  /** Only of what was bought in dollars. */
  costUsd: z.string().nullable(),
});
export type ProductPurchase = z.infer<typeof productPurchaseSchema>;
export const productPurchasesResponseSchema = pageInfoSchema.extend({ lines: z.array(productPurchaseSchema) });
export type ProductPurchasesResponse = z.infer<typeof productPurchasesResponseSchema>;
