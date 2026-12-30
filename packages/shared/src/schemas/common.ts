import { z } from "zod";

/** Amount in integer céntimos (PEN). */
export const centsSchema = z.number().int().nonnegative();

/**
 * Timestamps in responses are ISO 8601 UTC strings (`Date#toISOString()`),
 * which is also what Hono's `c.json` produces for `Date` values.
 */
export const isoDateTimeSchema = z.iso.datetime({ offset: true });

/** Business day in America/Lima, `YYYY-MM-DD`. Convert with `limaDayRange`. */
export const limaDateSchema = z.iso.date();

/** Body of every non-2xx JSON response. */
export const errorResponseSchema = z.object({ error: z.string() });
export type ErrorResponse = z.infer<typeof errorResponseSchema>;

/** Generic `{ ok: true }` acknowledgement. */
export const okResponseSchema = z.object({ ok: z.literal(true) });
export type OkResponse = z.infer<typeof okResponseSchema>;

/** Offset pagination for admin lists (query string, so values are coerced). */
export const pageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
});
export type PageQuery = z.infer<typeof pageQuerySchema>;

export const pageInfoSchema = z.object({
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
  /** Total rows matching the filters, across all pages. */
  total: z.number().int().nonnegative(),
});
export type PageInfo = z.infer<typeof pageInfoSchema>;

export const ticketWidthSchema = z.enum(["58", "80"]);
export type TicketWidth = z.infer<typeof ticketWidthSchema>;

export const paymentMethodKindSchema = z.enum(["cash", "wallet", "card", "transfer", "other"]);
export type PaymentMethodKind = z.infer<typeof paymentMethodKindSchema>;

export const saleNoteStatusSchema = z.enum(["issued", "voided"]);
export type SaleNoteStatus = z.infer<typeof saleNoteStatusSchema>;

/** Tax document a customer can ask for at the register. The ERP issues it from the sale note. */
export const requestedDocumentSchema = z.enum(["boleta", "factura"]);
export type RequestedDocument = z.infer<typeof requestedDocumentSchema>;

/** The boleta or factura of a sale, as the ERP last said (`document.status` of `@ticketya/contracts`). */
export const saleDocumentSchema = z.object({
  type: requestedDocumentSchema,
  /** Null until the ERP issues it. */
  series: z.string().nullable(),
  number: z.number().int().nullable(),
  /** `in_review`: someone has to look at it in the ERP. `cancelled`: SUNAT never got it, and the sale is void. */
  state: z.enum(["pending", "in_review", "accepted", "rejected", "voided", "cancelled"]),
  /** Why it was rejected or is in review, or why its void was refused, in Spanish. */
  reason: z.string().nullable(),
  /** Where the void of its sale is. Null: the ERP knows of none. */
  void: z.enum(["pending", "accepted", "rejected"]).nullable(),
  /** What a pending void needs from someone in the ERP, in Spanish. Null while it goes on by itself. */
  voidReason: z.string().nullable(),
  /** Credit notes that SUNAT did not reject. */
  creditNotes: z.array(
    z.object({
      series: z.string(),
      number: z.number().int(),
      amount: centsSchema,
      state: z.enum(["pending", "accepted"]),
    }),
  ),
});
export type SaleDocument = z.infer<typeof saleDocumentSchema>;

/** A boleta above this total must identify the customer (docs/erp/einvoicing.md, R8). Exactly S/ 700.00 does not. */
export const BOLETA_ANONYMOUS_MAX = 70_000;

/** Register note series, e.g. `NV01`. Unique per tenant. */
export const seriesSchema = z.string().regex(/^[A-Z0-9]{2,8}$/, "Series must be 2-8 uppercase letters or digits");

/** Peruvian RUC: 11 digits. */
export const rucSchema = z.string().regex(/^\d{11}$/, "RUC must be 11 digits");

/** Payment method as configured by the tenant. */
export const paymentMethodSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: paymentMethodKindSchema,
  /** Yape/Plin/transfer: the POS must ask for the operation number. */
  requiresReference: z.boolean(),
  active: z.boolean(),
  sortOrder: z.number().int(),
});
export type PaymentMethod = z.infer<typeof paymentMethodSchema>;

/** Business data printed on tickets. */
export const ticketSettingsSchema = z.object({
  businessName: z.string(),
  ruc: z.string().nullable(),
  address: z.string().nullable(),
  phone: z.string().nullable(),
  ticketWidth: ticketWidthSchema,
  ticketFooter: z.string().nullable(),
  hasLogo: z.boolean(),
  /**
   * Changes whenever the logo changes (e.g. the settings `updatedAt` in ms);
   * null without logo. Devices re-download `GET /api/v1/files/logo` when it differs.
   */
  logoVersion: z.string().nullable(),
});
export type TicketSettings = z.infer<typeof ticketSettingsSchema>;
