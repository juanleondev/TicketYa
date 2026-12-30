import {
  customerDocTypeSchema,
  isoDateTimeSchema,
  isValidRuc,
  pageInfoSchema,
  pageQuerySchema,
} from "@ticketya/shared";
import { z } from "zod";

/** Optional text: an empty field of a form is null. */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => value || null)
    .nullable();

const optionalUbigeo = z
  .string()
  .trim()
  .regex(/^(\d{6})?$/)
  .transform((value) => value || null)
  .nullable();

const DOC_NUMBER: Record<z.infer<typeof customerDocTypeSchema>, (value: string) => boolean> = {
  ruc: isValidRuc,
  dni: (value) => /^\d{8}$/.test(value),
  ce: (value) => /^[A-Z0-9]{4,12}$/.test(value),
  passport: (value) => /^[A-Z0-9]{4,12}$/.test(value),
};

const docNumberSchema = z.string().trim().toUpperCase().min(1).max(12);

function checkDocument(value: { docType: keyof typeof DOC_NUMBER; docNumber: string }, ctx: z.RefinementCtx) {
  if (!DOC_NUMBER[value.docType](value.docNumber)) {
    ctx.addIssue({ code: "custom", path: ["docNumber"], message: "Invalid document number" });
  }
}

const partyFields = z.object({
  name: z.string().trim().min(1).max(200),
  tradeName: optionalText(200),
  address: optionalText(300),
  ubigeo: optionalUbigeo,
  contactName: optionalText(200),
  contactPhone: optionalText(40),
  contactEmail: z
    .string()
    .trim()
    .pipe(z.union([z.literal("").transform(() => null), z.email().max(200)]))
    .nullable(),
  /** From the lookup, as it answered them. */
  taxStatus: optionalText(60),
  taxCondition: optionalText(60),
  taxCheckedAt: isoDateTimeSchema.nullable(),
  isCustomer: z.boolean(),
  sellerName: optionalText(200),
  paymentTermDays: z.number().int().min(0).max(365),
  /** Soles, as text: `"1500.50"`. */
  creditLimit: z.string().regex(/^\d{1,12}(\.\d{1,2})?$/),
  isSupplier: z.boolean(),
  supplierCurrency: z.enum(["PEN", "USD"]),
});

export const createPartyRequestSchema = partyFields
  .partial()
  .required({ name: true })
  .extend({ docType: customerDocTypeSchema, docNumber: docNumberSchema })
  .superRefine(checkDocument)
  .refine((value) => value.isCustomer || value.isSupplier, { path: ["isCustomer"] });
export type CreatePartyRequest = z.infer<typeof createPartyRequestSchema>;

/** Only the fields that change. The document changes as a whole, type and number. */
export const updatePartyRequestSchema = partyFields
  .partial()
  .extend({
    document: z
      .object({ docType: customerDocTypeSchema, docNumber: docNumberSchema })
      .superRefine(checkDocument)
      .optional(),
  })
  // `docNumber` on its own would be ignored without a word.
  .strict()
  .refine((changes) => Object.values(changes).some((value) => value !== undefined));
export type UpdatePartyRequest = z.infer<typeof updatePartyRequestSchema>;

/** Sent in the body, never in the URL: Cloudflare logs URLs, and names and documents are personal data. */
export const searchPartiesRequestSchema = pageQuerySchema.extend({
  /** Words, or parts of them, of the names and the document. */
  q: z.string().trim().max(100).optional(),
  role: z.enum(["customer", "supplier"]).optional(),
});
export type SearchPartiesRequest = z.infer<typeof searchPartiesRequestSchema>;

export const partyAddressRequestSchema = z.object({
  label: optionalText(80).optional(),
  address: z.string().trim().min(1).max(300),
  ubigeo: optionalUbigeo.optional(),
  reference: optionalText(300).optional(),
});
export type PartyAddressRequest = z.infer<typeof partyAddressRequestSchema>;

export const updatePartyAddressRequestSchema = partyAddressRequestSchema
  .partial()
  .refine((changes) => Object.values(changes).some((value) => value !== undefined));
export type UpdatePartyAddressRequest = z.infer<typeof updatePartyAddressRequestSchema>;

export const partySchema = z.object({
  id: z.uuid(),
  docType: customerDocTypeSchema,
  docNumber: z.string(),
  name: z.string(),
  tradeName: z.string().nullable(),
  address: z.string().nullable(),
  ubigeo: z.string().nullable(),
  contactName: z.string().nullable(),
  contactPhone: z.string().nullable(),
  contactEmail: z.string().nullable(),
  taxStatus: z.string().nullable(),
  taxCondition: z.string().nullable(),
  taxCheckedAt: isoDateTimeSchema.nullable(),
  isCustomer: z.boolean(),
  sellerName: z.string().nullable(),
  paymentTermDays: z.number().int(),
  creditLimit: z.string(),
  isSupplier: z.boolean(),
  supplierCurrency: z.enum(["PEN", "USD"]),
  /** Set when it was deleted: it is still found by id, for the history. */
  deletedAt: isoDateTimeSchema.nullable(),
});
export type Party = z.infer<typeof partySchema>;

export const partyAddressSchema = z.object({
  id: z.uuid(),
  label: z.string().nullable(),
  address: z.string(),
  ubigeo: z.string().nullable(),
  reference: z.string().nullable(),
});
export type PartyAddress = z.infer<typeof partyAddressSchema>;

export const partyResponseSchema = z.object({ party: partySchema.extend({ addresses: z.array(partyAddressSchema) }) });
export type PartyResponse = z.infer<typeof partyResponseSchema>;

export const partyAddressResponseSchema = z.object({ address: partyAddressSchema });
export type PartyAddressResponse = z.infer<typeof partyAddressResponseSchema>;

export const searchPartiesResponseSchema = pageInfoSchema.extend({ parties: z.array(partySchema) });
export type SearchPartiesResponse = z.infer<typeof searchPartiesResponseSchema>;

export const lookupPartyRequestSchema = z
  .object({ docType: z.enum(["ruc", "dni"]), docNumber: docNumberSchema })
  .superRefine(checkDocument);
export type LookupPartyRequest = z.infer<typeof lookupPartyRequestSchema>;

export const foundDocumentSchema = z.object({
  name: z.string(),
  address: z.string().nullable(),
  ubigeo: z.string().nullable(),
  taxStatus: z.string().nullable(),
  taxCondition: z.string().nullable(),
  taxCheckedAt: isoDateTimeSchema.nullable(),
});
export type FoundDocument = z.infer<typeof foundDocumentSchema>;

export const lookupPartyResponseSchema = z.discriminatedUnion("status", [
  /** Already a customer or a supplier: add the missing role to it instead of creating another. */
  z.object({ status: z.literal("registered"), party: partySchema }),
  z.object({ status: z.literal("found"), data: foundDocumentSchema }),
  z.object({ status: z.literal("not_found") }),
  /** The service failed or is not configured: the user types the data. */
  z.object({ status: z.literal("unavailable") }),
]);
export type LookupPartyResponse = z.infer<typeof lookupPartyResponseSchema>;
