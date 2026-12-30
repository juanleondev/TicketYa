import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { branch } from "./branch";
import { id, instant, quantity, timestamps } from "./columns";
import { documentSeries } from "./document-series";
import { SALES_DOCUMENT_STATUSES, UNRESOLVED_STATUSES } from "./document-status";
import { party } from "./party";
import { product } from "./product";
import { salesDocument } from "./sales-document";
import { stockTransfer } from "./stock-transfer";
import { tenantId } from "./tenant";

/** How the goods travel, as the guide prints it. */
export type GuideTransport =
  | {
      kind: "private";
      plate: string;
      driver: {
        idType: "dni" | "ce" | "passport";
        idNumber: string;
        firstNames: string;
        lastNames: string;
        licence: string;
      };
    }
  | { kind: "private_light" }
  | { kind: "public"; carrier: { ruc: string; name: string; mtcNumber: string | null } };

const listOf = (values: readonly string[]) =>
  sql.join(
    values.map((value) => sql.raw(`'${value}'`)),
    sql`, `,
  );

/**
 * A sender's despatch guide, with copies of everything it prints. Like a `sales_document`, it is never
 * edited or deleted: a trigger refuses to change any of these columns except `status`, `sendNextAt` and
 * `sendTries`, which mean the same as there. A column added later is frozen too.
 */
export const despatchGuide = pgTable(
  "despatch_guide",
  {
    id: id(),
    tenantId: tenantId(),
    /** Where the goods leave from. */
    branchId: uuid("branch_id").notNull(),
    seriesId: uuid("series_id").notNull(),
    series: text("series").notNull(),
    number: integer("number").notNull(),
    issuedAt: instant("issued_at").notNull(),
    /** Day of `issuedAt` in Lima: SUNAT's deadline counts from it. */
    issueDate: date("issue_date").notNull(),
    /** User id in TicketYa of who issued it. */
    issuedBy: text("issued_by"),

    issuerRuc: text("issuer_ruc").notNull(),
    issuerName: text("issuer_name").notNull(),
    issuerAddress: text("issuer_address"),
    issuerUbigeo: text("issuer_ubigeo"),
    establishmentCode: text("establishment_code").notNull(),

    reason: text("reason", { enum: ["sale", "branch_transfer", "other"] }).notNull(),
    /** Only for `other`. */
    reasonText: text("reason_text"),
    /** Null in a transfer: it is the company itself. */
    recipientId: uuid("recipient_id"),
    recipientDocType: text("recipient_doc_type", { enum: ["ruc", "dni", "ce", "passport"] }).notNull(),
    recipientDocNumber: text("recipient_doc_number").notNull(),
    recipientName: text("recipient_name").notNull(),
    /** The factura or boleta of these goods, if it was issued before. */
    salesDocumentId: uuid("sales_document_id"),
    /** The transfer between branches that carries these goods, and moves their stock. */
    transferId: uuid("transfer_id"),

    /** Day the goods leave, or the day the carrier gets them. */
    transportDate: date("transport_date").notNull(),
    transport: jsonb("transport").$type<GuideTransport>().notNull(),
    /** With the packaging. */
    grossWeight: numeric("gross_weight", { precision: 15, scale: 3 }).notNull(),
    weightUnit: text("weight_unit", { enum: ["KGM", "TNE"] }).notNull(),
    packages: integer("packages").notNull(),
    originAddress: text("origin_address").notNull(),
    originUbigeo: text("origin_ubigeo").notNull(),
    destinationAddress: text("destination_address").notNull(),
    destinationUbigeo: text("destination_ubigeo").notNull(),
    /** Code of the branch they go to, only in a transfer. */
    destinationEstablishmentCode: text("destination_establishment_code"),
    note: text("note"),

    /** False when the goods already left with something else, such as its factura. */
    movesStock: boolean("moves_stock").notNull(),
    status: text("status", { enum: SALES_DOCUMENT_STATUSES }).notNull().default("pending"),
    sendNextAt: instant("send_next_at").defaultNow(),
    sendTries: integer("send_tries").notNull().default(0),
    ...timestamps,
  },
  (t) => [
    unique("despatch_guide_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("despatch_guide_number_idx").on(t.tenantId, t.series, t.number),
    index("despatch_guide_issued_idx").on(t.tenantId, t.issuedAt, t.id),
    index("despatch_guide_recipient_idx").on(t.tenantId, t.recipientId),
    index("despatch_guide_sales_document_idx").on(t.tenantId, t.salesDocumentId),
    index("despatch_guide_transfer_idx").on(t.tenantId, t.transferId),
    index("despatch_guide_send_idx").on(t.sendNextAt).where(sql`${t.sendNextAt} is not null`),
    index("despatch_guide_unresolved_idx")
      .on(t.tenantId, t.status, t.branchId)
      .where(sql`${t.status} in (${listOf(UNRESOLVED_STATUSES)})`),
    foreignKey({
      name: "despatch_guide_branch_fk",
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branch.tenantId, branch.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "despatch_guide_series_fk",
      columns: [t.tenantId, t.seriesId],
      foreignColumns: [documentSeries.tenantId, documentSeries.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "despatch_guide_recipient_fk",
      columns: [t.tenantId, t.recipientId],
      foreignColumns: [party.tenantId, party.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "despatch_guide_sales_document_fk",
      columns: [t.tenantId, t.salesDocumentId],
      foreignColumns: [salesDocument.tenantId, salesDocument.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "despatch_guide_transfer_fk",
      columns: [t.tenantId, t.transferId],
      foreignColumns: [stockTransfer.tenantId, stockTransfer.id],
    }).onDelete("restrict"),
    check("despatch_guide_number_check", sql`left(${t.series}, 1) = 'T' and ${t.number} between 1 and 99999999`),
    check(
      "despatch_guide_reason_check",
      sql`${t.reason} in ('sale', 'branch_transfer', 'other') and (${t.reason} = 'other') = (${t.reasonText} is not null)
        and (${t.reason} = 'sale' or ${t.salesDocumentId} is null)`,
    ),
    check(
      "despatch_guide_transfer_check",
      sql`(${t.reason} = 'branch_transfer') = (${t.transferId} is not null)
        and (${t.reason} = 'branch_transfer') = (${t.recipientId} is null)
        and (${t.reason} = 'branch_transfer') = (${t.destinationEstablishmentCode} is not null)
        and not (${t.reason} = 'branch_transfer' and ${t.movesStock})`,
    ),
    check(
      "despatch_guide_transport_check",
      sql`coalesce(${t.transport} ->> 'kind' in ('private', 'private_light', 'public'), false)
        and ${t.transportDate} >= ${t.issueDate} and ${t.grossWeight} > 0 and ${t.weightUnit} in ('KGM', 'TNE') and ${t.packages} > 0`,
    ),
    check(
      "despatch_guide_places_check",
      sql`${t.originUbigeo} ~ '^[0-9]{6}$' and ${t.destinationUbigeo} ~ '^[0-9]{6}$'`,
    ),
    check("despatch_guide_status_check", sql`${t.status} in (${listOf(SALES_DOCUMENT_STATUSES)})`),
  ],
);

/** Lines of a guide, a ledger. It has no prices. */
export const despatchGuideLine = pgTable(
  "despatch_guide_line",
  {
    id: id(),
    tenantId: tenantId(),
    guideId: uuid("guide_id").notNull(),
    /** 1, 2, 3… as printed. It is also the `source_line` of its stock movement. */
    position: integer("position").notNull(),
    /** Null for free text, which moves no stock. */
    productId: uuid("product_id"),
    code: text("code"),
    sunatCode: text("sunat_code"),
    description: text("description").notNull(),
    unitName: text("unit_name").notNull(),
    unitSunatCode: text("unit_sunat_code").notNull(),
    quantity: quantity("quantity").notNull(),
    ...timestamps,
  },
  (t) => [
    unique("despatch_guide_line_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("despatch_guide_line_position_idx").on(t.tenantId, t.guideId, t.position),
    index("despatch_guide_line_product_idx").on(t.tenantId, t.productId),
    foreignKey({
      name: "despatch_guide_line_guide_fk",
      columns: [t.tenantId, t.guideId],
      foreignColumns: [despatchGuide.tenantId, despatchGuide.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "despatch_guide_line_product_fk",
      columns: [t.tenantId, t.productId],
      foreignColumns: [product.tenantId, product.id],
    }).onDelete("restrict"),
    check("despatch_guide_line_quantity_check", sql`${t.position} > 0 and ${t.quantity} > 0`),
  ],
);
