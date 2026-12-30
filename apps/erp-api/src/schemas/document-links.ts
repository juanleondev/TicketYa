import { isoDateTimeSchema } from "@ticketya/shared";
import { z } from "zod";
import { salesDocumentLineSchema, salesDocumentSchema } from "./sales-documents";

export const documentLinkSchema = z.object({
  /** Whoever has it can download the document: the page is `/d/<token>` in the web app. */
  token: z.string(),
  at: isoDateTimeSchema,
});
export type DocumentLink = z.infer<typeof documentLinkSchema>;
/** Null: it has none, or it was turned off. */
export type DocumentLinkResponse = { link: DocumentLink | null };

const { customer, credits, payment } = salesDocumentSchema.shape;

/**
 * What the paper says, and all that the customer gets: no ids, nor what was paid or is still owed, nor who sold it.
 * Parsing with it drops the rest.
 */
export const printableDocumentSchema = salesDocumentSchema
  .pick({
    type: true,
    series: true,
    number: true,
    issuedAt: true,
    issueDate: true,
    issuer: true,
    currency: true,
    igvPercentage: true,
    taxed: true,
    exempt: true,
    unaffected: true,
    igv: true,
    total: true,
  })
  .extend({
    customer: customer.unwrap().omit({ id: true }).nullable(),
    lines: z.array(
      salesDocumentLineSchema.pick({
        position: true,
        code: true,
        description: true,
        unitName: true,
        quantity: true,
        unitPrice: true,
        total: true,
      }),
    ),
    credits: credits.unwrap().pick({ series: true, number: true, reason: true }).nullable(),
    payment: payment.unwrap().pick({ condition: true, instalments: true }).nullable(),
  });
export type PrintableDocument = z.infer<typeof printableDocumentSchema>;

export interface PublicDocumentResponse {
  document: PrintableDocument;
  /** Whether SUNAT already took it. The page always says it. */
  accepted: boolean;
  /** Digest of the signature. Null while it is not signed: it has no files yet. */
  hash: string | null;
  /** Of the branch. */
  phone: string | null;
  hasLogo: boolean;
}
