/** The boleta or factura of a register sale, to print it. TicketYa asks for it from the register and from its panel. */
import { z } from "zod";
import { documentTypeSchema, idSchema, reasonSchema, timestampSchema } from "./fields";

export const printDocumentRequestSchema = z.object({
  tenantId: idSchema,
  saleNoteId: z.uuid(),
  /** Who gives it to the customer. TicketYa checks that they belong to the business. */
  userId: idSchema,
  /** Only to know if it can be printed: `available` instead of `ready`, and nothing is saved. */
  onlyCheck: z.boolean().optional(),
});
export type PrintDocumentRequest = z.infer<typeof printDocumentRequestSchema>;

/** In soles, as the ERP keeps it: `"118.00"`. */
const amountSchema = z.string().regex(/^\d+\.\d{2}$/);
const decimalSchema = z.string().regex(/^\d+(\.\d+)?$/);

/** Everything SUNAT requires on the paper, as it was when the document was issued. */
export const printableDocumentSchema = z.object({
  id: z.uuid(),
  type: documentTypeSchema,
  /** `F001`. */
  series: z.string().min(1),
  number: z.number().int().positive(),
  issuedAt: timestampSchema,
  issuer: z.object({ ruc: z.string(), name: z.string(), address: z.string().nullable() }),
  /** Null in a boleta without a document. */
  customer: z
    .object({
      docType: z.enum(["ruc", "dni", "ce", "passport"]),
      docNumber: z.string(),
      name: z.string(),
      address: z.string().nullable(),
    })
    .nullable(),
  lines: z
    .array(
      z.object({
        description: z.string(),
        quantity: decimalSchema,
        unitName: z.string(),
        /** With IGV. */
        unitPrice: decimalSchema,
        total: amountSchema,
      }),
    )
    .min(1),
  taxed: amountSchema,
  exempt: amountSchema,
  unaffected: amountSchema,
  igvPercentage: decimalSchema,
  igv: amountSchema,
  total: amountSchema,
  /** The total, spelled as SUNAT asks. */
  words: z.string(),
  /** Digest of its signature. */
  hash: z.string().min(1),
  /** Text of its QR code. */
  qrText: z.string().min(1).max(500),
});
export type PrintableDocument = z.infer<typeof printableDocumentSchema>;

/**
 * - `ready`: from now on the ERP counts it as given to the customer, so its document can no longer be voided. Not when it
 *   was only a preview.
 * - `available`: it can be printed. Only for `onlyCheck`.
 * - `pending`: it has no number or no signature yet. Ask again.
 * - `refused`: it must not be given. Asking again changes nothing until someone looks at it.
 */
export const printDocumentAnswerSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ready"), document: printableDocumentSchema }),
  printableDocumentSchema.pick({ type: true, series: true, number: true }).extend({ status: z.literal("available") }),
  z.object({ status: z.literal("pending") }),
  /** In Spanish: the seller reads it. */
  z.object({ status: z.literal("refused"), reason: reasonSchema }),
]);
export type PrintDocumentAnswer = z.infer<typeof printDocumentAnswerSchema>;

/**
 * A link with which the customer opens the document without an account. `ready` counts as given to them, as printing
 * does. Asking again gives the same link, until someone turns it off in the ERP.
 */
export const shareDocumentAnswerSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ready"), url: z.url() }),
  z.object({ status: z.literal("pending") }),
  z.object({ status: z.literal("refused"), reason: reasonSchema }),
]);
export type ShareDocumentAnswer = z.infer<typeof shareDocumentAnswerSchema>;
