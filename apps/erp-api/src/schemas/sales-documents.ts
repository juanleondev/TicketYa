import { decimal } from "@ticketya/erp-db/decimal";
import { isoDateTimeSchema, limaDateSchema } from "@ticketya/shared";
import { z } from "zod";
import { cleanText } from "./fields";
import { SUNAT_UNITS } from "./product-catalogs";
import { IGV_TYPES } from "./products";

const uuid = z.uuid().toLowerCase();
const positive = (format: RegExp) =>
  z
    .string()
    // Aborts, because `decimal` throws on what is not a number.
    .regex(format, { abort: true })
    .refine((value) => decimal(value).gt("0"));

export const SALES_DOCUMENT_TYPES = ["factura", "boleta"] as const;
export const CURRENCIES = ["PEN", "USD"] as const;
/** Soles. Above it, SUNAT wants to know who bought (R8 of docs/erp/einvoicing.md). */
export const ANONYMOUS_LIMIT = "700";
const UNIT_CODES = Object.keys(SUNAT_UNITS) as (keyof typeof SUNAT_UNITS)[];

const lineRequestSchema = z
  .strictObject({
    /** Without one, the line is free text: it has IGV, moves no stock and is marked for review. */
    productId: uuid.optional(),
    /** What the document prints. By default, the description of the product. */
    description: cleanText(500).optional(),
    /** Only for free text; units by default. A product has its own. */
    unit: z.enum(UNIT_CODES).optional(),
    quantity: positive(/^\d{1,7}(\.\d{1,4})?$/),
    /** With IGV and in the currency of the document, as text: `"12.50"`. */
    unitPrice: positive(/^\d{1,9}(\.\d{1,7})?$/),
  })
  .superRefine((line, ctx) => {
    if (!line.productId && !line.description) ctx.addIssue({ code: "custom", path: ["description"] });
    if (line.productId && line.unit) ctx.addIssue({ code: "custom", path: ["unit"] });
  });

export const salesDocumentParamSchema = z.object({ id: uuid });

// Strict: ignoring a field, such as a date or a number, would look like it was used.
export const issueSalesDocumentRequestSchema = z.strictObject({
  branchId: uuid,
  type: z.enum(SALES_DOCUMENT_TYPES),
  /** A factura always needs one. */
  customerId: uuid.nullable().default(null),
  currency: z.enum(CURRENCIES).default("PEN"),
  lines: z.array(lineRequestSchema).min(1).max(500),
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

export const salesDocumentSchema = z.object({
  id: z.uuid(),
  branchId: z.uuid(),
  type: z.enum(SALES_DOCUMENT_TYPES),
  series: z.string(),
  number: z.number().int(),
  /** Where it is with SUNAT. The states are in docs/erp/einvoicing.md. */
  status: z.string(),
  issuedAt: isoDateTimeSchema,
  /** In Lima. */
  issueDate: limaDateSchema,
  soldAt: isoDateTimeSchema,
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
