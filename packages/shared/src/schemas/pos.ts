/**
 * Contracts of the register API (`/api/v1/pos/*`, `Authorization: Bearer
 * <deviceToken>`). See docs/mvp-contract.md.
 */
import { z } from "zod";
import { isValidRuc } from "../ruc";
import { posOpenLoanSchema } from "./cash-movement";
import {
  isoDateTimeSchema,
  paymentMethodSchema,
  requestedDocumentSchema,
  saleDocumentSchema,
  ticketSettingsSchema,
} from "./common";
import { productSchema } from "./product";
import { syncPullQuerySchema, syncPullResponseSchema, syncPushRequestSchema, syncPushResponseSchema } from "./sync";

// ---------------------------------------------------------------------------
// Bootstrap

export const posStoreSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** Null: tickets print the business address (`settings.address`). Same for `phone`. */
  address: z.string().nullable(),
  phone: z.string().nullable(),
});
export type PosStore = z.infer<typeof posStoreSchema>;

export const posRegisterSchema = z.object({
  id: z.string(),
  name: z.string(),
  series: z.string(),
  /** Last number confirmed by the server; the device uses max(local, server) + 1. */
  lastNumber: z.number().int().nonnegative(),
});
export type PosRegister = z.infer<typeof posRegisterSchema>;

/** Member with a cashier PIN; the device verifies PINs offline with `verifyPin`. */
export const posSellerSchema = z.object({
  id: z.string(),
  name: z.string(),
  pinHash: z.string(),
});
export type PosSeller = z.infer<typeof posSellerSchema>;

export const posBootstrapResponseSchema = z.object({
  settings: ticketSettingsSchema,
  store: posStoreSchema,
  register: posRegisterSchema,
  /** Active methods only, ordered by `sortOrder` then name. */
  paymentMethods: z.array(paymentMethodSchema),
  sellers: z.array(posSellerSchema),
  /** Tenant synonym groups for `expandQuery` from @ticketya/search. */
  synonyms: z.array(z.array(z.string())),
  /** Active loans of the device's store still owing money, oldest first. */
  openLoans: z.array(posOpenLoanSchema),
  /** Set when the store's own system can confirm price and stock (`POST /pos/live-products`). */
  liveSearch: z
    .object({
      /** Name shown to the seller in the middle of a sentence: `Susii`, `el ERP`. */
      source: z.string(),
      timeoutMs: z.number().int().positive(),
      /** Whether it also answers `GET /pos/live-search`. If not, it is only asked about products the device knows. */
      searchable: z.boolean(),
      /** When the synced copy was last refreshed from the source. */
      copySyncedAt: isoDateTimeSchema.nullable(),
    })
    .nullable(),
  /** Whether other businesses share their catalog with this one (`GET /pos/products/:id/elsewhere`). */
  sharedCatalogs: z.boolean(),
  /** Set when the ERP issues boletas and facturas for this business: the seller can choose one. */
  documents: z
    .object({
      /** The register's initial choice. Null: only the sale note. */
      default: requestedDocumentSchema.nullable(),
    })
    .nullable(),
});
export type PosBootstrapResponse = z.infer<typeof posBootstrapResponseSchema>;

export const posBootstrapQuerySchema = z.object({
  /** What the register could not send before asking. Missing in registers that have not updated. */
  unsent: z.coerce.number().int().nonnegative().optional(),
});

// ---------------------------------------------------------------------------
// Catalog pull and sale note push (same protocol as the old /v1/sync routes)

export const posCatalogQuerySchema = syncPullQuerySchema;
export type PosCatalogQuery = z.infer<typeof posCatalogQuerySchema>;

export const posCatalogResponseSchema = syncPullResponseSchema;
export type PosCatalogResponse = z.infer<typeof posCatalogResponseSchema>;

/** Notes whose `registerId` is not the authenticated device's register are rejected. */
export const posSaleNotesRequestSchema = syncPushRequestSchema;
export type PosSaleNotesRequest = z.infer<typeof posSaleNotesRequestSchema>;

export const posSaleNotesResponseSchema = syncPushResponseSchema;
export type PosSaleNotesResponse = z.infer<typeof posSaleNotesResponseSchema>;

// ---------------------------------------------------------------------------
// Semantic search

export const posSearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(200),
});
export type PosSearchQuery = z.infer<typeof posSearchQuerySchema>;

/** Also the return type of the API's shared semantic search helper. */
export const semanticSearchResultSchema = z.object({
  /** False when the AI or VECTORIZE binding is missing (e.g. local dev); `productIds` is then empty. */
  available: z.boolean(),
  /** Best match first, at most 20, only active and non-deleted products. */
  productIds: z.array(z.string()),
});
export type SemanticSearchResult = z.infer<typeof semanticSearchResultSchema>;

export const posSearchResponseSchema = semanticSearchResultSchema;
export type PosSearchResponse = z.infer<typeof posSearchResponseSchema>;

// ---------------------------------------------------------------------------
// Live search (the store's own system)

export const posLiveSearchQuerySchema = z.object({ q: z.string().trim().min(2).max(200) });
export type PosLiveSearchQuery = z.infer<typeof posLiveSearchQuerySchema>;

/** `POST /pos/live-products`: current price and stock of products the device already knows. */
export const posLiveProductsRequestSchema = z.object({ productIds: z.array(z.string().min(1)).min(1).max(6) });
export type PosLiveProductsRequest = z.infer<typeof posLiveProductsRequestSchema>;

/** `POST /pos/sale-notes/:id/document/print`: the boleta or factura of a sale of this register. */
export const posPrintDocumentRequestSchema = z.strictObject({
  /** Who gives it to the customer. */
  sellerId: z.string().min(1),
  /** Only to know if it can be printed. It does not count as given. */
  onlyCheck: z.boolean().optional(),
});
export type PosPrintDocumentRequest = z.infer<typeof posPrintDocumentRequestSchema>;

/** `POST /pos/sale-notes/:id/document/share`: a link to it for the customer. */
export const posShareDocumentRequestSchema = posPrintDocumentRequestSchema.pick({ sellerId: true });
export type PosShareDocumentRequest = z.infer<typeof posShareDocumentRequestSchema>;

/** `POST /pos/customer-name`: the name behind a number. In the body, and not in the address: it is personal data. */
export const posCustomerNameRequestSchema = z.discriminatedUnion("docType", [
  z.object({ docType: z.literal("dni"), docNumber: z.string().regex(/^\d{8}$/) }),
  z.object({ docType: z.literal("ruc"), docNumber: z.string().refine(isValidRuc) }),
]);
export type PosCustomerNameRequest = z.infer<typeof posCustomerNameRequestSchema>;

/** `POST /pos/documents`: how the boletas and facturas of some sales of this register are going. */
export const posDocumentsRequestSchema = z.strictObject({ saleNoteIds: z.array(z.uuid()).min(1).max(100) });
export type PosDocumentsRequest = z.infer<typeof posDocumentsRequestSchema>;

/** Only the sales that this register made and the server has. */
export const posDocumentsResponseSchema = z.object({
  documents: z.array(
    z.object({
      saleNoteId: z.string(),
      /** The sale is void, which only the panel can do. */
      voided: z.boolean(),
      /** Null while the ERP has said nothing of it. */
      document: saleDocumentSchema.nullable(),
    }),
  ),
});
export type PosDocumentsResponse = z.infer<typeof posDocumentsResponseSchema>;

/** Always registered in the server, so a sale note can reference its `id` right away. */
export const liveProductSchema = productSchema.omit({ version: true, deleted: true, active: true }).extend({
  /** Informative only, of the register's own branch when the source has several. Null when it is not known. */
  stock: z.number().nullable(),
  /** The other branches of the same business. Omitted by sources without branches. */
  otherBranches: z.array(z.object({ name: z.string(), stock: z.number() })).optional(),
});
export type LiveProduct = z.infer<typeof liveProductSchema>;

/** `available: false` when the source failed or timed out: the device then uses its synced copy. */
export const posLiveSearchResponseSchema = z.object({
  available: z.boolean(),
  products: z.array(liveProductSchema),
  /** Matches of the source left out because they have no price in soles. Omitted when there are none. */
  skipped: z.number().int().positive().optional(),
});
export type PosLiveSearchResponse = z.infer<typeof posLiveSearchResponseSchema>;

// ---------------------------------------------------------------------------
// The same or a similar product in businesses that share their catalog

/** Only what the other business agreed to show: never its codes, ids or purchase prices. */
export const elsewhereProductSchema = z.object({
  businessName: z.string(),
  name: z.string(),
  brand: z.string().nullable(),
  unit: z.string().nullable(),
  /** Sale price. */
  price: productSchema.shape.price,
  priceUsd: productSchema.shape.priceUsd,
  /** Null when that business's system did not confirm it; products known to be sold out are left out. */
  stock: z.number().nullable(),
  /** `same`: the code matches; `similar`: by name or meaning. */
  match: z.enum(["same", "similar"]),
});
export type ElsewhereProduct = z.infer<typeof elsewhereProductSchema>;

export const posElsewhereResponseSchema = z.object({ products: z.array(elsewhereProductSchema) });
export type PosElsewhereResponse = z.infer<typeof posElsewhereResponseSchema>;
