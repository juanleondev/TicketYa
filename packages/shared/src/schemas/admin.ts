/**
 * Contracts of the admin API (`/api/v1/admin/*`, Better Auth session with an
 * active organization and role owner/admin). See docs/mvp-contract.md.
 */
import { z } from "zod";
import { pinSchema } from "../pin";
import {
  centsSchema,
  isoDateTimeSchema,
  limaDateSchema,
  pageInfoSchema,
  pageQuerySchema,
  paymentMethodKindSchema,
  paymentMethodSchema,
  requestedDocumentSchema,
  rucSchema,
  saleDocumentSchema,
  saleNoteStatusSchema,
  seriesSchema,
  ticketSettingsSchema,
  ticketWidthSchema,
} from "./common";
import { connectorTypeSchema, usdRateSchema } from "./connector";
import { customerDocTypeSchema } from "./sale-note";

/**
 * Optional free text from a form: trimmed, `""` becomes null (clear the
 * field) and `undefined` means "leave unchanged" on updates.
 */
const nullableText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => (value === "" ? null : value))
    .nullable()
    .optional();

const nullableRuc = z
  .string()
  .trim()
  .refine((value) => value === "" || rucSchema.safeParse(value).success, "RUC must be 11 digits")
  .transform((value) => (value === "" ? null : value))
  .nullable()
  .optional();

const fromToRefinement = {
  check: (value: { from?: string; to?: string }) => !value.from || !value.to || value.from <= value.to,
  params: { message: "`from` must be on or before `to`", path: ["to"] },
};

// ---------------------------------------------------------------------------
// Onboarding and session

export const onboardingRequestSchema = z.object({
  businessName: z.string().trim().min(1).max(200),
  ruc: nullableRuc,
  address: nullableText(300),
  phone: nullableText(40),
});
export type OnboardingRequest = z.input<typeof onboardingRequestSchema>;
export type OnboardingInput = z.output<typeof onboardingRequestSchema>;

export const onboardingResponseSchema = z.object({
  tenantId: z.string(),
  storeId: z.string(),
  registerId: z.string(),
  connectorId: z.string(),
});
export type OnboardingResponse = z.infer<typeof onboardingResponseSchema>;

export const adminMeResponseSchema = z.object({
  user: z.object({ id: z.string(), name: z.string(), email: z.string() }),
  tenantId: z.string(),
  organizationName: z.string(),
  /** Better Auth member role (`owner`, `admin`). */
  role: z.string(),
  /** False until `POST /admin/onboarding` created the tenant settings. */
  onboarded: z.boolean(),
  /** Where the browser goes to enter the ERP. Null when the business does not have it. */
  erpUrl: z.string().nullable(),
});
export type AdminMeResponse = z.infer<typeof adminMeResponseSchema>;

// ---------------------------------------------------------------------------
// Settings

export const adminSettingsSchema = ticketSettingsSchema.extend({
  email: z.string().nullable(),
});
export type AdminSettings = z.infer<typeof adminSettingsSchema>;

export const settingsResponseSchema = z.object({ settings: adminSettingsSchema });
export type SettingsResponse = z.infer<typeof settingsResponseSchema>;

/** Partial update: omitted fields are kept, `null` or `""` clears nullable ones. */
export const updateSettingsRequestSchema = z.object({
  businessName: z.string().trim().min(1).max(200).optional(),
  ruc: nullableRuc,
  address: nullableText(300),
  phone: nullableText(40),
  email: nullableText(200),
  ticketWidth: ticketWidthSchema.optional(),
  ticketFooter: nullableText(500),
});
export type UpdateSettingsRequest = z.input<typeof updateSettingsRequestSchema>;
export type UpdateSettingsInput = z.output<typeof updateSettingsRequestSchema>;

export const LOGO_MAX_BYTES = 256 * 1024;
export const LOGO_CONTENT_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

/** Multipart body of `POST /admin/settings/logo` (field `file`). */
export const logoUploadFormSchema = z.object({
  file: z
    .instanceof(File)
    .refine((file) => file.size > 0 && file.size <= LOGO_MAX_BYTES, "Logo must be at most 256 KB")
    .refine(
      (file) => (LOGO_CONTENT_TYPES as readonly string[]).includes(file.type),
      "Logo must be a PNG, JPEG or WebP image",
    ),
});
export type LogoUploadForm = z.infer<typeof logoUploadFormSchema>;

// ---------------------------------------------------------------------------
// Stores and registers

export const adminStoreSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** Printed on tickets instead of the business address; null prints the business one. */
  address: z.string().nullable(),
  phone: z.string().nullable(),
  /** Inactive stores keep their history but cannot have active registers. */
  active: z.boolean(),
});
export type AdminStore = z.infer<typeof adminStoreSchema>;

export const storesResponseSchema = z.object({ stores: z.array(adminStoreSchema) });
export type StoresResponse = z.infer<typeof storesResponseSchema>;

export const createStoreRequestSchema = z.object({
  name: z.string().trim().min(1).max(80),
  address: nullableText(300),
  phone: nullableText(40),
});
export type CreateStoreRequest = z.input<typeof createStoreRequestSchema>;
export type CreateStoreInput = z.output<typeof createStoreRequestSchema>;

/** Partial update: omitted fields are kept, `null` or `""` clears nullable ones. */
export const updateStoreRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    address: nullableText(300),
    phone: nullableText(40),
    active: z.boolean().optional(),
  })
  .refine((value) => Object.values(value).some((v) => v !== undefined), "Nothing to update");
export type UpdateStoreRequest = z.input<typeof updateStoreRequestSchema>;
export type UpdateStoreInput = z.output<typeof updateStoreRequestSchema>;

export const storeResponseSchema = z.object({ store: adminStoreSchema });
export type StoreResponse = z.infer<typeof storeResponseSchema>;

export const adminRegisterSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  storeName: z.string(),
  name: z.string(),
  series: z.string(),
  /** Last number confirmed by the server. */
  lastNumber: z.number().int().nonnegative(),
  active: z.boolean(),
  /** A device token was issued (`device_token_hash` is set). */
  hasDevice: z.boolean(),
  /** Last time that device had sent everything it had. Null: not that the server knows. */
  lastSyncAt: isoDateTimeSchema.nullable(),
  /** What a sale starts with at this register, only for a business with the ERP. Null: only the sale note. */
  defaultDocument: requestedDocumentSchema.nullable(),
  createdAt: isoDateTimeSchema,
});
export type AdminRegister = z.infer<typeof adminRegisterSchema>;

export const registersResponseSchema = z.object({ registers: z.array(adminRegisterSchema) });
export type RegistersResponse = z.infer<typeof registersResponseSchema>;

export const createRegisterRequestSchema = z.object({
  storeId: z.string().min(1),
  name: z.string().trim().min(1).max(80),
  /** Uppercased before validation; 409 if the tenant already uses it. */
  series: z.string().trim().toUpperCase().pipe(seriesSchema),
});
export type CreateRegisterRequest = z.input<typeof createRegisterRequestSchema>;

/**
 * One change at a time. A register never changes store: its notes and series belong to the one it was
 * created in. `defaultDocument` answers 409 without the ERP.
 */
export const updateRegisterRequestSchema = z.union([
  z.strictObject({ active: z.boolean() }),
  z.strictObject({ defaultDocument: requestedDocumentSchema.nullable() }),
]);
export type UpdateRegisterRequest = z.infer<typeof updateRegisterRequestSchema>;

export const registerResponseSchema = z.object({ register: adminRegisterSchema });
export type RegisterResponse = z.infer<typeof registerResponseSchema>;

export const activateRegisterResponseSchema = z.object({
  /** Shown once: 32 random bytes, base64url. Only its SHA-256 hex hash is stored. */
  deviceToken: z.string(),
  register: adminRegisterSchema,
});
export type ActivateRegisterResponse = z.infer<typeof activateRegisterResponseSchema>;

// ---------------------------------------------------------------------------
// Team: sellers and PINs

/** Domain of the placeholder emails of PIN-only sellers (no password login). */
export const SELLER_EMAIL_DOMAIN = "sellers.ticketya.invalid";

export const adminSellerSchema = z.object({
  /** Better Auth user id; this is the `sellerId` of sale notes. */
  id: z.string(),
  memberId: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.string(),
  hasPin: z.boolean(),
  /** Created from the admin panel: PIN only, cannot sign in with a password. */
  pinOnly: z.boolean(),
});
export type AdminSeller = z.infer<typeof adminSellerSchema>;

/** Every member of the organization, including owners and admins. */
export const sellersResponseSchema = z.object({ sellers: z.array(adminSellerSchema) });
export type SellersResponse = z.infer<typeof sellersResponseSchema>;

export const createSellerRequestSchema = z.object({
  name: z.string().trim().min(1).max(100),
  pin: pinSchema,
});
export type CreateSellerRequest = z.infer<typeof createSellerRequestSchema>;

export const setPinRequestSchema = z.object({ pin: pinSchema });
export type SetPinRequest = z.infer<typeof setPinRequestSchema>;

export const sellerResponseSchema = z.object({ seller: adminSellerSchema });
export type SellerResponse = z.infer<typeof sellerResponseSchema>;

// ---------------------------------------------------------------------------
// Payment methods

/** Includes inactive methods, ordered by `sortOrder` then name. */
export const paymentMethodsResponseSchema = z.object({ paymentMethods: z.array(paymentMethodSchema) });
export type PaymentMethodsResponse = z.infer<typeof paymentMethodsResponseSchema>;

export const createPaymentMethodRequestSchema = z.object({
  name: z.string().trim().min(1).max(60),
  kind: paymentMethodKindSchema,
  requiresReference: z.boolean().default(false),
});
export type CreatePaymentMethodRequest = z.input<typeof createPaymentMethodRequestSchema>;

export const updatePaymentMethodRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(60).optional(),
    kind: paymentMethodKindSchema.optional(),
    requiresReference: z.boolean().optional(),
    active: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(1000).optional(),
  })
  .refine((value) => Object.values(value).some((v) => v !== undefined), "Nothing to update");
export type UpdatePaymentMethodRequest = z.infer<typeof updatePaymentMethodRequestSchema>;

export const paymentMethodResponseSchema = z.object({ paymentMethod: paymentMethodSchema });
export type PaymentMethodResponse = z.infer<typeof paymentMethodResponseSchema>;

// ---------------------------------------------------------------------------
// Connectors and catalog sync

export const restApiProviderSchema = z.enum(["mock", "susii", "erp"]);
export type RestApiProvider = z.infer<typeof restApiProviderSchema>;

export const syncRunSchema = z.object({
  id: z.string(),
  connectorId: z.string(),
  mode: z.enum(["incremental", "full"]),
  status: z.enum(["running", "succeeded", "failed"]),
  received: z.number().int(),
  upserted: z.number().int(),
  deleted: z.number().int(),
  error: z.string().nullable(),
  startedAt: isoDateTimeSchema,
  finishedAt: isoDateTimeSchema.nullable(),
});
export type SyncRun = z.infer<typeof syncRunSchema>;

export const adminConnectorSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: connectorTypeSchema,
  status: z.enum(["active", "paused", "error"]),
  storeId: z.string().nullable(),
  /** `config.provider` of `rest_api` connectors (e.g. `mock`); null for agents. */
  provider: z.string().nullable(),
  /** Live search settings; null when the source cannot be searched live. */
  live: z
    .object({
      timeoutMs: z.number().int(),
      businessId: z.string(),
      priceField: z.string(),
      stockField: z.string().nullable(),
      /** Soles per dollar; null when the admin has not set it. */
      usdRate: z.number().nullable(),
    })
    .nullable(),
  lastSyncAt: isoDateTimeSchema.nullable(),
  createdAt: isoDateTimeSchema,
  /** Most recent run by `startedAt`, if any. */
  lastRun: syncRunSchema.nullable(),
});
export type AdminConnector = z.infer<typeof adminConnectorSchema>;

export const connectorsResponseSchema = z.object({
  connectors: z.array(adminConnectorSchema),
  /** Whether the business has the ERP, so its catalog can be the source. */
  erpAvailable: z.boolean(),
});
export type ConnectorsResponse = z.infer<typeof connectorsResponseSchema>;

export const createConnectorRequestSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("sqlserver_agent"),
    name: z.string().trim().min(1).max(100),
    storeId: z.string().min(1).nullish(),
  }),
  z.object({
    type: z.literal("rest_api"),
    name: z.string().trim().min(1).max(100),
    provider: z.literal("mock"),
  }),
]);
export type CreateConnectorRequest = z.infer<typeof createConnectorRequestSchema>;

const susiiTokenSchema = z.string().trim().min(1).max(500);
const susiiBusinessIdSchema = z
  .string()
  .trim()
  .regex(/^\d{1,12}$/);

/**
 * `POST /admin/connectors/susii/preview`: reads a few products to check the
 * credentials. Without `token`, uses the stored one.
 */
export const susiiPreviewRequestSchema = z.object({
  businessId: susiiBusinessIdSchema,
  token: susiiTokenSchema.optional(),
});
export type SusiiPreviewRequest = z.infer<typeof susiiPreviewRequestSchema>;

export const susiiPreviewResponseSchema = z.object({
  /** Fields holding a number in the sample; the admin picks the sale price and the stock. */
  fields: z.array(z.string()),
  suggestedPriceField: z.string().nullable(),
  suggestedStockField: z.string().nullable(),
  products: z.array(
    z.object({
      name: z.string(),
      code: z.string().nullable(),
      /** `PEN`, `USD`…; null when the source does not say. */
      currency: z.string().nullable(),
      values: z.record(z.string(), z.number()),
    }),
  ),
});
export type SusiiPreviewResponse = z.infer<typeof susiiPreviewResponseSchema>;

/** `PUT /admin/connectors/susii`: connects Susii, or updates the tenant's Susii connector. */
export const saveSusiiConnectorRequestSchema = z.object({
  businessId: susiiBusinessIdSchema,
  /** Omitted to keep the stored token. */
  token: susiiTokenSchema.optional(),
  priceField: z.string().min(1).max(200),
  stockField: z.string().min(1).max(200).nullable(),
  /** Soles per dollar, to sell the products priced in dollars; null leaves them out. */
  usdRate: usdRateSchema.nullable().default(null),
  timeoutMs: z.number().int().min(500).max(10_000),
});
export type SaveSusiiConnectorRequest = z.infer<typeof saveSusiiConnectorRequestSchema>;

export const saveSusiiConnectorResponseSchema = z.object({ connector: adminConnectorSchema });
export type SaveSusiiConnectorResponse = z.infer<typeof saveSusiiConnectorResponseSchema>;

/** `PUT /admin/connectors/erp`: the ERP becomes the only source of the catalog. */
export const connectErpResponseSchema = z.object({ connector: adminConnectorSchema });
export type ConnectErpResponse = z.infer<typeof connectErpResponseSchema>;

/** `POST /admin/connectors/:id/resume`: back to an agent that the ERP replaced. */
export const resumeConnectorResponseSchema = z.object({ connector: adminConnectorSchema });
export type ResumeConnectorResponse = z.infer<typeof resumeConnectorResponseSchema>;

export const createConnectorResponseSchema = z.object({
  connector: adminConnectorSchema,
  /** `sqlserver_agent` only, shown once; only its SHA-256 hex hash is stored. */
  agentToken: z.string().nullable(),
});
export type CreateConnectorResponse = z.infer<typeof createConnectorResponseSchema>;

/** `POST /admin/connectors/:id/sync` (202): the run created for the enqueued batches. */
export const triggerSyncResponseSchema = z.object({ run: syncRunSchema });
export type TriggerSyncResponse = z.infer<typeof triggerSyncResponseSchema>;

export const syncRunsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type SyncRunsQuery = z.infer<typeof syncRunsQuerySchema>;

/** Most recent first. */
export const syncRunsResponseSchema = z.object({ runs: z.array(syncRunSchema) });
export type SyncRunsResponse = z.infer<typeof syncRunsResponseSchema>;

// ---------------------------------------------------------------------------
// Products

export const productSearchQuerySchema = z.object({
  /** Empty lists products by name. */
  q: z.string().trim().max(200).default(""),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type ProductSearchQuery = z.infer<typeof productSearchQuerySchema>;

export const adminProductSchema = z.object({
  id: z.string(),
  externalId: z.string(),
  connectorId: z.string().nullable(),
  sku: z.string().nullable(),
  barcode: z.string().nullable(),
  name: z.string(),
  brand: z.string().nullable(),
  category: z.string().nullable(),
  unit: z.string().nullable(),
  price: centsSchema,
  active: z.boolean(),
  embeddingStatus: z.enum(["pending", "done", "skipped"]),
  updatedAt: isoDateTimeSchema,
  /** How the product matched `q`: FTS5 (`text`) or Vectorize (`semantic`); null without query. */
  match: z.enum(["text", "semantic"]).nullable(),
});
export type AdminProduct = z.infer<typeof adminProductSchema>;

/** Non-deleted products; text matches first, then semantic-only matches. */
export const productSearchResponseSchema = z.object({
  products: z.array(adminProductSchema),
  /** Whether the AI and VECTORIZE bindings are configured. */
  semanticAvailable: z.boolean(),
});
export type ProductSearchResponse = z.infer<typeof productSearchResponseSchema>;

// ---------------------------------------------------------------------------
// Sale notes

export const saleNotesQuerySchema = pageQuerySchema
  .extend({
    /** Lima days, inclusive; filter on `issuedAt`. */
    from: limaDateSchema.optional(),
    to: limaDateSchema.optional(),
    storeId: z.string().min(1).optional(),
    sellerId: z.string().min(1).optional(),
    registerId: z.string().min(1).optional(),
    status: saleNoteStatusSchema.optional(),
    /** `yes`: `exportedAt` set, `no`: not exported yet; omitted: both. */
    exported: z.enum(["yes", "no"]).optional(),
    /** By its document in the ERP. `review`: rejected or in review. `voided`: also those cancelled. */
    document: z.enum(["pending", "accepted", "review", "voided"]).optional(),
  })
  .refine(fromToRefinement.check, fromToRefinement.params);
export type SaleNotesQuery = z.infer<typeof saleNotesQuerySchema>;

export const adminPrintDocumentRequestSchema = z.object({
  /** Only to look at it: the ERP does not count it as given to the customer. */
  preview: z.boolean().default(false),
});

export const saleNoteSummarySchema = z.object({
  id: z.string(),
  series: z.string(),
  number: z.number().int(),
  storeId: z.string(),
  /** Ends in " (desactivada)" if the store is: its name may be in use again. */
  storeName: z.string(),
  registerId: z.string(),
  registerName: z.string(),
  sellerId: z.string(),
  sellerName: z.string(),
  customerDocType: customerDocTypeSchema.nullable(),
  customerDocNumber: z.string().nullable(),
  customerName: z.string().nullable(),
  /** What the customer asked for, not whether it was issued. */
  requestedDocument: requestedDocumentSchema.nullable(),
  /** Null without news of the ERP: none was asked for, the business has no ERP, or the sale is on its way. */
  document: saleDocumentSchema.nullable(),
  subtotal: centsSchema,
  itemsDiscount: centsSchema,
  /** Note-level discount. */
  discount: centsSchema,
  total: centsSchema,
  status: saleNoteStatusSchema,
  itemCount: z.number().int(),
  /** Has free-text items not reconciled yet. */
  hasPendingUnlisted: z.boolean(),
  issuedAt: isoDateTimeSchema,
  receivedAt: isoDateTimeSchema,
  voidedAt: isoDateTimeSchema.nullable(),
  exportedAt: isoDateTimeSchema.nullable(),
});
export type SaleNoteSummary = z.infer<typeof saleNoteSummarySchema>;

/** What one store sold with the filters of the list, on every page. Voided notes do not count. */
export const saleNoteStoreTotalSchema = z.object({
  storeId: z.string(),
  storeName: z.string(),
  issuedCount: z.number().int().nonnegative(),
  issuedTotal: centsSchema,
});
export type SaleNoteStoreTotal = z.infer<typeof saleNoteStoreTotalSchema>;

/** Newest `issuedAt` first. */
export const saleNotesResponseSchema = pageInfoSchema.extend({
  saleNotes: z.array(saleNoteSummarySchema),
  /** Only stores with a matching note, by name. */
  storeTotals: z.array(saleNoteStoreTotalSchema),
});
export type SaleNotesResponse = z.infer<typeof saleNotesResponseSchema>;

export const saleNoteItemDetailSchema = z.object({
  id: z.string(),
  position: z.number().int(),
  productId: z.string().nullable(),
  description: z.string(),
  quantity: z.number(),
  unitPrice: centsSchema,
  discount: centsSchema,
  total: centsSchema,
  isUnlisted: z.boolean(),
  reconciledProductId: z.string().nullable(),
  reconciledProductName: z.string().nullable(),
  reconciledAt: isoDateTimeSchema.nullable(),
});
export type SaleNoteItemDetail = z.infer<typeof saleNoteItemDetailSchema>;

export const saleNotePaymentDetailSchema = z.object({
  id: z.string(),
  paymentMethodId: z.string(),
  paymentMethodName: z.string(),
  amount: centsSchema,
  reference: z.string().nullable(),
  voucherId: z.string().nullable(),
  /** False while the register has not uploaded the photo yet (e.g. it is offline). */
  voucherUploaded: z.boolean(),
});
export type SaleNotePaymentDetail = z.infer<typeof saleNotePaymentDetailSchema>;

export const saleNoteDetailSchema = saleNoteSummarySchema.extend({
  tendered: centsSchema.nullable(),
  note: z.string().nullable(),
  voidReason: z.string().nullable(),
  voidedByName: z.string().nullable(),
  exportBatchId: z.string().nullable(),
  items: z.array(saleNoteItemDetailSchema),
  payments: z.array(saleNotePaymentDetailSchema),
});
export type SaleNoteDetail = z.infer<typeof saleNoteDetailSchema>;

export const saleNoteDetailResponseSchema = z.object({ saleNote: saleNoteDetailSchema });
export type SaleNoteDetailResponse = z.infer<typeof saleNoteDetailResponseSchema>;

// Sale notes with a repeated number, kept apart until an administrator decides

export const heldSaleNoteStateSchema = z.enum(["pending", "recorded", "discarded"]);
export type HeldSaleNoteState = z.infer<typeof heldSaleNoteStateSchema>;

export const heldSaleNotesQuerySchema = pageQuerySchema.extend({ state: heldSaleNoteStateSchema.default("pending") });
export type HeldSaleNotesQuery = z.infer<typeof heldSaleNotesQuerySchema>;

export const heldSaleNoteSchema = saleNoteSummarySchema
  .pick({
    id: true,
    series: true,
    number: true,
    storeName: true,
    registerName: true,
    sellerName: true,
    customerDocType: true,
    customerDocNumber: true,
    customerName: true,
    requestedDocument: true,
    subtotal: true,
    itemsDiscount: true,
    discount: true,
    total: true,
    issuedAt: true,
    receivedAt: true,
  })
  .extend({
    tendered: centsSchema.nullable(),
    note: z.string().nullable(),
    items: z.array(saleNoteItemDetailSchema.pick({ id: true, description: true, quantity: true, total: true })),
    payments: z.array(saleNotePaymentDetailSchema.omit({ paymentMethodId: true })),
    state: heldSaleNoteStateSchema,
    resolvedAt: isoDateTimeSchema.nullable(),
    resolvedByName: z.string().nullable(),
    discardReason: z.string().nullable(),
    /** Id of the sale note that has the number. */
    sameNumberId: z.string().nullable(),
    /** The number it got when it was recorded. */
    recordedAs: z.object({ series: z.string(), number: z.number().int() }).nullable(),
  });
export type HeldSaleNote = z.infer<typeof heldSaleNoteSchema>;

/** Newest `issuedAt` first. */
export const heldSaleNotesResponseSchema = pageInfoSchema.extend({ saleNotes: z.array(heldSaleNoteSchema) });
export type HeldSaleNotesResponse = z.infer<typeof heldSaleNotesResponseSchema>;

export const heldSaleNotesSummarySchema = z.object({ pending: z.number().int().nonnegative() });
export type HeldSaleNotesSummary = z.infer<typeof heldSaleNotesSummarySchema>;

export const discardHeldSaleNoteRequestSchema = z.object({ reason: z.string().trim().min(3).max(300) });

/** 409 if the note is already voided. */
export const voidSaleNoteRequestSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});
export type VoidSaleNoteRequest = z.infer<typeof voidSaleNoteRequestSchema>;

// ---------------------------------------------------------------------------
// Unlisted (free-text) items

/** `pending`: not reviewed; `linked`: mapped to a product; `confirmed`: accepted as-is. */
export const unlistedItemStatusSchema = z.enum(["pending", "linked", "confirmed"]);
export type UnlistedItemStatus = z.infer<typeof unlistedItemStatusSchema>;

export const unlistedItemsQuerySchema = pageQuerySchema.extend({
  status: z.enum(["pending", "linked", "confirmed", "all"]).default("pending"),
});
export type UnlistedItemsQuery = z.infer<typeof unlistedItemsQuerySchema>;

export const unlistedItemSchema = z.object({
  id: z.string(),
  saleNoteId: z.string(),
  series: z.string(),
  number: z.number().int(),
  saleNoteStatus: saleNoteStatusSchema,
  issuedAt: isoDateTimeSchema,
  sellerName: z.string(),
  description: z.string(),
  quantity: z.number(),
  unitPrice: centsSchema,
  total: centsSchema,
  status: unlistedItemStatusSchema,
  reconciledProductId: z.string().nullable(),
  reconciledProductName: z.string().nullable(),
  reconciledByName: z.string().nullable(),
  reconciledAt: isoDateTimeSchema.nullable(),
});
export type UnlistedItem = z.infer<typeof unlistedItemSchema>;

/** Oldest `issuedAt` first, so the backlog is worked in order. */
export const unlistedItemsResponseSchema = pageInfoSchema.extend({ items: z.array(unlistedItemSchema) });
export type UnlistedItemsResponse = z.infer<typeof unlistedItemsResponseSchema>;

export const reconcileItemRequestSchema = z.object({
  /** Product to link; `null` confirms the free-text item as-is. */
  productId: z.string().min(1).nullable(),
});
export type ReconcileItemRequest = z.infer<typeof reconcileItemRequestSchema>;

export const reconcileItemResponseSchema = z.object({ item: unlistedItemSchema });
export type ReconcileItemResponse = z.infer<typeof reconcileItemResponseSchema>;

// ---------------------------------------------------------------------------
// Sales delivered to the ERP

/**
 * `pending`: on their way, or failing. `review`: sold before the ERP was enabled and received later,
 * someone has to decide. `skipped`: they will not be sent, by decision or because their sale was not.
 */
export const erpDeliveryViewSchema = z.enum(["pending", "review", "skipped"]);
export type ErpDeliveryView = z.infer<typeof erpDeliveryViewSchema>;

export const erpDeliveriesQuerySchema = pageQuerySchema.extend({ view: erpDeliveryViewSchema.default("pending") });
export type ErpDeliveriesQuery = z.infer<typeof erpDeliveriesQuerySchema>;

export const erpDeliveryErrorSchema = z.enum(["queue_failed", "invalid", "too_large", "dead_letter"]);
export type ErpDeliveryError = z.infer<typeof erpDeliveryErrorSchema>;

export const erpDeliverySchema = z.object({
  id: z.string(),
  /** `link`: a free-text item linked to a product later. */
  kind: z.enum(["sale", "void", "link"]),
  saleNoteId: z.string(),
  series: z.string(),
  number: z.number().int(),
  /** Ends in " (desactivada)" if the store is. */
  storeName: z.string(),
  total: centsSchema,
  saleNoteStatus: saleNoteStatusSchema,
  issuedAt: isoDateTimeSchema,
  receivedAt: isoDateTimeSchema,
  /** When the sale, the void or the link was recorded. */
  createdAt: isoDateTimeSchema,
  attempts: z.number().int().nonnegative(),
  /** Last time it was queued. Without an error, only the ERP's confirmation is missing. */
  publishedAt: isoDateTimeSchema.nullable(),
  /** Null while it is held. */
  nextAttemptAt: isoDateTimeSchema.nullable(),
  error: erpDeliveryErrorSchema.nullable(),
  /** Whether an admin can still send it: it is in review, or was skipped by decision. */
  canSend: z.boolean(),
});
export type ErpDelivery = z.infer<typeof erpDeliverySchema>;

/** Oldest first, except `skipped`, newest first. */
export const erpDeliveriesResponseSchema = pageInfoSchema.extend({ deliveries: z.array(erpDeliverySchema) });
export type ErpDeliveriesResponse = z.infer<typeof erpDeliveriesResponseSchema>;

export const erpDeliverySummarySchema = z.object({
  /** False for a business without the ERP: everything else is 0. */
  enabled: z.boolean(),
  pending: z.number().int().nonnegative(),
  review: z.number().int().nonnegative(),
  /** Those in review, failing, or not confirmed by the ERP after almost a day of attempts. */
  attention: z.number().int().nonnegative(),
});
export type ErpDeliverySummary = z.infer<typeof erpDeliverySummarySchema>;

const erpDeliveryIdsSchema = z.array(z.string().min(1)).min(1).max(50);

export const resendErpDeliveriesRequestSchema = z.object({ ids: erpDeliveryIdsSchema });
export type ResendErpDeliveriesRequest = z.infer<typeof resendErpDeliveriesRequestSchema>;

/**
 * `send: false` leaves them out; it can be changed later. Sending cannot be undone. `from` is the view
 * the person decided on, so that an old list does not undo what someone else decided after it was loaded.
 */
export const decideErpDeliveriesRequestSchema = z
  .object({ ids: erpDeliveryIdsSchema, send: z.boolean(), from: z.enum(["review", "skipped"]) })
  .refine(({ send, from }) => send || from === "review", { path: ["from"], message: "Ya están sin enviar." });
export type DecideErpDeliveriesRequest = z.infer<typeof decideErpDeliveriesRequestSchema>;

/** How many changed. Those someone else changed first are left out. */
export const erpDeliveriesChangedResponseSchema = z.object({ changed: z.number().int().positive() });
export type ErpDeliveriesChangedResponse = z.infer<typeof erpDeliveriesChangedResponseSchema>;

// ---------------------------------------------------------------------------
// Excel exports

/** Filters as stored in `export_batch.filters` (the parsed create request). */
export const exportFiltersSchema = z.object({
  from: limaDateSchema,
  to: limaDateSchema,
  /** Missing in exports made before this filter existed: every store. */
  storeId: z.string().nullish(),
  sellerId: z.string().nullish(),
  status: saleNoteStatusSchema.nullish(),
  onlyNotExported: z.boolean(),
});
export type ExportFilters = z.infer<typeof exportFiltersSchema>;

export const createExportRequestSchema = z
  .object({
    /** Lima days, inclusive; filter on `issuedAt`. */
    from: limaDateSchema,
    to: limaDateSchema,
    storeId: z.string().min(1).nullish(),
    sellerId: z.string().min(1).nullish(),
    status: saleNoteStatusSchema.nullish(),
    /** Skip notes already included in a previous export. */
    onlyNotExported: z.boolean().default(true),
  })
  .refine(fromToRefinement.check, fromToRefinement.params);
export type CreateExportRequest = z.input<typeof createExportRequestSchema>;
export type CreateExportInput = z.output<typeof createExportRequestSchema>;

export const exportBatchSchema = z.object({
  id: z.string(),
  status: z.enum(["pending", "ready", "failed"]),
  filters: exportFiltersSchema,
  noteCount: z.number().int().nonnegative(),
  /** Download name, e.g. `notas-2026-12-01_2026-12-02.xlsx`. */
  fileName: z.string(),
  requestedByName: z.string().nullable(),
  createdAt: isoDateTimeSchema,
  completedAt: isoDateTimeSchema.nullable(),
});
export type ExportBatch = z.infer<typeof exportBatchSchema>;

/** `POST /admin/exports` (201). 422 when no note matches the filters. */
export const exportBatchResponseSchema = z.object({ exportBatch: exportBatchSchema });
export type ExportBatchResponse = z.infer<typeof exportBatchResponseSchema>;

/** Newest first, at most 50. */
export const exportsResponseSchema = z.object({ exports: z.array(exportBatchSchema) });
export type ExportsResponse = z.infer<typeof exportsResponseSchema>;

export function exportFileName(filters: Pick<ExportFilters, "from" | "to">): string {
  return `notas-${filters.from}_${filters.to}.xlsx`;
}
