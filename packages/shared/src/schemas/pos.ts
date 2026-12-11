/**
 * Contracts of the register API (`/api/v1/pos/*`, `Authorization: Bearer
 * <deviceToken>`). See docs/mvp-contract.md.
 */
import { z } from "zod";
import { posOpenLoanSchema } from "./cash-movement";
import { paymentMethodSchema, ticketSettingsSchema } from "./common";
import { syncPullQuerySchema, syncPullResponseSchema, syncPushRequestSchema, syncPushResponseSchema } from "./sync";

// ---------------------------------------------------------------------------
// Bootstrap

export const posStoreSchema = z.object({
  id: z.string(),
  name: z.string(),
  address: z.string().nullable(),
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
});
export type PosBootstrapResponse = z.infer<typeof posBootstrapResponseSchema>;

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
