import { isoDateTimeSchema, limaDateSchema, pageInfoSchema, pageQuerySchema } from "@ticketya/shared";
import { z } from "zod";
import { cleanText, daySchema, ubigeoSchema } from "./fields";
import { isServiceUnit } from "./product-catalogs";
import { positive, quantitySchema, SALES_DOCUMENT_STATUSES, SALES_DOCUMENT_TYPES, UNIT_CODES } from "./sales-documents";

const uuid = z.uuid().toLowerCase();
/** People type `ABC-123` or `abc 123`; SUNAT wants `ABC123`. */
const code = (format: RegExp) =>
  z
    .string()
    .max(40)
    .transform((value) => value.replace(/[\s-]/g, "").toUpperCase())
    .pipe(z.string().regex(format));

export const plateSchema = code(/^(?!0+$)[A-Z0-9]{6,8}$/);
export const driverSchema = z.strictObject({
  idType: z.enum(["dni", "ce", "passport"]),
  idNumber: code(/^[A-Z0-9]{4,12}$/),
  firstNames: cleanText(250),
  lastNames: cleanText(250),
  licence: code(/^(?!0+$)[A-Z0-9]{9,10}$/),
});
export const isDniRight = ({ idType, idNumber = "" }: { idType?: string; idNumber?: string }) =>
  idType !== "dni" || /^\d{8}$/.test(idNumber);
export const carrierSchema = z.strictObject({
  ruc: z
    .string()
    .trim()
    .regex(/^\d{11}$/),
  name: cleanText(250),
  /** Its registration at the Ministry of Transport. */
  mtcNumber: code(/^[A-Z0-9]{1,20}$/)
    .nullable()
    .default(null),
});

export const guideTransportSchema = z.discriminatedUnion("kind", [
  /** In vehicles of the company. */
  z.strictObject({
    kind: z.literal("private"),
    plate: plateSchema,
    driver: driverSchema.refine(isDniRight, { path: ["idNumber"] }),
  }),
  /** In a car or a motorcycle: SUNAT does not ask for the vehicle or the driver. */
  z.strictObject({ kind: z.literal("private_light") }),
  /** Another company takes the goods. */
  z.strictObject({ kind: z.literal("public"), carrier: carrierSchema }),
]);

const reasonSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("sale"),
    /** False when the goods already left with a sale of the register. With a factura or a boleta they always did. */
    movesStock: z.boolean().default(true),
  }),
  z.strictObject({
    kind: z.literal("other"),
    description: cleanText(100).pipe(z.string().min(3)),
    /** Whether the goods leave the stock. Never assumed: somebody must have said it. */
    movesStock: z.boolean(),
  }),
]);

const lineRequestSchema = z
  .strictObject({
    /** Without one, the line is free text and moves no stock. */
    productId: uuid.optional(),
    /** What the guide prints. By default, the name of the product. */
    description: cleanText(500).optional(),
    /** Only for free text; units by default. A guide has no services. */
    unit: z
      .enum(UNIT_CODES)
      .refine((unit) => !isServiceUnit(unit))
      .optional(),
    quantity: quantitySchema,
  })
  .superRefine((line, ctx) => {
    if (!line.productId && !line.description) ctx.addIssue({ code: "custom", path: ["description"] });
    if (line.productId && line.unit) ctx.addIssue({ code: "custom", path: ["unit"] });
  });

const weightSchema = z.strictObject({
  value: positive(/^\d{1,12}(\.\d{1,3})?$/),
  unit: z.enum(["KGM", "TNE"]).default("KGM"),
});
const placeSchema = z.strictObject({ ubigeo: ubigeoSchema, address: cleanText(500) });

/** How the goods travel: the same for every reason. */
const carriage = {
  /** Day the goods leave, or the day the carrier gets them. */
  transportDate: daySchema,
  transport: guideTransportSchema,
  /** With the packaging. */
  grossWeight: weightSchema,
  packages: z.number().int().min(1).max(999_999),
  note: cleanText(250).optional(),
};
/** The guide of a transfer between branches: the rest comes from the transfer. */
export const transferGuideRequestSchema = z.strictObject(carriage);
export type TransferGuideRequest = z.infer<typeof transferGuideRequestSchema>;

// Strict: ignoring a field, such as a date or a number, would look like it was used.
export const issueDespatchGuideRequestSchema = z
  .strictObject({
    ...carriage,
    /** The goods leave from its address. */
    branchId: uuid,
    recipientId: uuid,
    reason: reasonSchema,
    /** The factura or boleta of these goods, if it was issued before: then their stock already moved. */
    salesDocumentId: uuid.optional(),
    destination: placeSchema,
    lines: z.array(lineRequestSchema).min(1).max(500),
  })
  .refine(({ reason, salesDocumentId }) => reason.kind === "sale" || !salesDocumentId, { path: ["salesDocumentId"] });
export type IssueDespatchGuideRequest = z.infer<typeof issueDespatchGuideRequestSchema>;

export const despatchGuideSchema = z.object({
  id: z.uuid(),
  branchId: z.uuid(),
  series: z.string(),
  number: z.number().int(),
  /** Where it is with SUNAT. The goods may leave only once it is `accepted`. */
  status: z.enum(SALES_DOCUMENT_STATUSES),
  issuedAt: isoDateTimeSchema,
  issueDate: limaDateSchema,
  issuer: z.object({
    ruc: z.string(),
    name: z.string(),
    address: z.string().nullable(),
    ubigeo: z.string().nullable(),
    establishmentCode: z.string(),
  }),
  recipient: z.object({
    /** Null in a transfer between branches: it is the company itself. */
    id: z.uuid().nullable(),
    docType: z.enum(["ruc", "dni", "ce", "passport"]),
    docNumber: z.string(),
    name: z.string(),
  }),
  reason: z.object({ kind: z.enum(["sale", "branch_transfer", "other"]), description: z.string().nullable() }),
  salesDocument: z
    .object({ id: z.uuid(), type: z.enum(SALES_DOCUMENT_TYPES), series: z.string(), number: z.number().int() })
    .nullable(),
  /** The transfer between branches that moves their stock. */
  transfer: z.object({ id: z.uuid(), number: z.number().int() }).nullable(),
  transportDate: limaDateSchema,
  transport: guideTransportSchema,
  grossWeight: z.object({ value: z.string(), unit: z.enum(["KGM", "TNE"]) }),
  packages: z.number().int(),
  origin: z.object({ ubigeo: z.string(), address: z.string() }),
  destination: z.object({
    ubigeo: z.string(),
    address: z.string(),
    /** When it is a branch of the company. */
    establishmentCode: z.string().nullable(),
  }),
  note: z.string().nullable(),
  /** Whether the goods left the stock with it, and not with its sales document or its transfer. */
  movesStock: z.boolean(),
  lines: z.array(
    z.object({
      position: z.number().int(),
      productId: z.uuid().nullable(),
      code: z.string().nullable(),
      sunatCode: z.string().nullable(),
      description: z.string(),
      unitName: z.string(),
      unitSunatCode: z.string(),
      quantity: z.string(),
      /** Of a sale, what no factura or boleta has yet. Null when it is not invoiced from here. */
      toInvoice: z.string().nullable(),
    }),
  ),
});
export type DespatchGuide = z.infer<typeof despatchGuideSchema>;
export const despatchGuideResponseSchema = z.object({ guide: despatchGuideSchema });
export type DespatchGuideResponse = z.infer<typeof despatchGuideResponseSchema>;

export const closeGuideRequestSchema = z.strictObject({
  /**
   * `voided`: SUNAT accepted it, and somebody voided it in SUNAT's portal before the goods left. `cancelled`: those
   * goods do not travel. `superseded`: they do, with another guide. `expired`: its day to be sent is over. `accepted`,
   * only for a `conflict`: what SUNAT has is this guide.
   */
  as: z.enum(["voided", "cancelled", "superseded", "expired", "accepted"]),
  reason: z.string().trim().min(1).max(500),
  /** Whoever closes it looked its number up in SUNAT's portal. */
  checkedInSunat: z.boolean().default(false),
  /** Of a guide that took goods out of the stock. Never assumed: somebody may have counted them since. */
  goods: z.enum(["never_left", "returned"]).optional(),
  /** When they were back on the shelf, if it was not now. */
  returnedAt: isoDateTimeSchema.optional(),
});
export type CloseGuideRequest = z.output<typeof closeGuideRequestSchema>;

export const issueDespatchGuideResponseSchema = despatchGuideResponseSchema.extend({
  /** Products that went below zero, to warn. */
  shortages: z.array(z.object({ productId: z.uuid(), warehouseId: z.uuid(), balance: z.string() })),
});
export type IssueDespatchGuideResponse = z.infer<typeof issueDespatchGuideResponseSchema>;

const filtersSchema = pageQuerySchema.extend({
  branchId: uuid.optional(),
  status: z.enum(SALES_DOCUMENT_STATUSES).optional(),
  recipientId: uuid.optional(),
  salesDocumentId: uuid.optional(),
  transferId: uuid.optional(),
  /** `T001` or `T001-12`. */
  number: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^T[0-9A-Z]{3}(-\d{1,8})?$/)
    .optional(),
  /** Issue dates, both included. */
  from: daySchema.optional(),
  to: daySchema.optional(),
});
const inOrder = ({ from, to }: { from?: string; to?: string }) => !from || !to || from <= to;
export const despatchGuideListQuerySchema = filtersSchema.refine(inOrder, { path: ["to"] });
/** Sent in the body, never in the URL: Cloudflare logs URLs, and names and documents are personal data. */
export const searchDespatchGuidesRequestSchema = filtersSchema
  .extend({
    /** A number (`T001-12`, `T001` or `12`), or words of the name or the document of the recipient. */
    q: z.string().trim().min(1).max(100).optional(),
  })
  .refine(inOrder, { path: ["to"] });
/** Both ways of asking: only a search has `q`. */
export type DespatchGuideListQuery = z.infer<typeof searchDespatchGuidesRequestSchema>;

/** A row of the list: without its lines, issuer, transport or places. */
export const despatchGuideSummarySchema = despatchGuideSchema.pick({
  id: true,
  branchId: true,
  series: true,
  number: true,
  status: true,
  issuedAt: true,
  issueDate: true,
  recipient: true,
  reason: true,
  salesDocument: true,
  transfer: true,
  transportDate: true,
});
export type DespatchGuideSummary = z.infer<typeof despatchGuideSummarySchema>;
export const despatchGuidesResponseSchema = pageInfoSchema.extend({ guides: z.array(despatchGuideSummarySchema) });
export type DespatchGuidesResponse = z.infer<typeof despatchGuidesResponseSchema>;

/** What is left to send of each product of a factura or a boleta, without its other guides and credit notes. */
export const toSendResponseSchema = z.object({
  lines: z.array(
    z.object({
      productId: z.uuid(),
      code: z.string().nullable(),
      description: z.string(),
      unitName: z.string(),
      /** The most that a guide may take. */
      quantity: z.string(),
      /**
       * What is left for sure. Less than `quantity` when some was sent and some credited: nobody says whether what
       * came back had been sent.
       */
      certain: z.string(),
    }),
  ),
  /** What it sold without a product: nothing says how much of it was sent. */
  otherGoods: z.array(z.string()),
});
export type ToSendResponse = z.infer<typeof toSendResponseSchema>;
