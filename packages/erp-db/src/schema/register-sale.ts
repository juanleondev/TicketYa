import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { branch, warehouse } from "./branch";
import { amount, id, instant, quantity, timestamps, unitPrice } from "./columns";
import { product } from "./product";
import { salesDocument } from "./sales-document";
import { tenantId } from "./tenant";

/** Every message of TicketYa about a sale, as it came, each one once. A ledger. */
export const ticketyaMessage = pgTable(
  "ticketya_message",
  {
    id: id(),
    tenantId: tenantId(),
    /** Its own id, the same every time it is sent again. */
    messageId: uuid("message_id").notNull(),
    type: text("type").notNull(),
    version: integer("version").notNull(),
    saleNoteId: uuid("sale_note_id").notNull(),
    /** When it happened in TicketYa. */
    occurredAt: instant("occurred_at").notNull(),
    /** `data` of the message. */
    data: jsonb("data").notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("ticketya_message_message_idx").on(t.tenantId, t.messageId),
    index("ticketya_message_sale_idx").on(t.tenantId, t.saleNoteId, t.type),
  ],
);

/**
 * - `awaiting_sale`: its void came first.
 * - `waiting`: nothing was done with it yet; `waiting_reason` says why.
 * - `to_invoice`: its goods left the stock. It has no document.
 * - `invoiced`: it has a document.
 * - `void_pending`: void in TicketYa after having a document, which is still valid. Its goods are still out.
 *   `followDocuments` gives it a credit note.
 * - `voided`: void in TicketYa, with its goods back.
 */
export const REGISTER_SALE_STATUSES = [
  "awaiting_sale",
  "waiting",
  "to_invoice",
  "invoiced",
  "void_pending",
  "voided",
] as const;
export type RegisterSaleStatus = (typeof REGISTER_SALE_STATUSES)[number];
/** `no_branch`: no branch is linked to its store. */
export const REGISTER_SALE_WAITING_REASONS = ["no_branch"] as const;
/**
 * Why its document could not be issued. `customer` and `amounts` need someone; `other` is something of the business,
 * such as a series, and is tried again by itself. `document`: the one it had lost its validity, or SUNAT refused the
 * credit note of a void sale.
 */
export const REGISTER_SALE_DOCUMENT_PROBLEMS = ["customer", "amounts", "other", "document"] as const;

/** A sale of a TicketYa register, one row per sale note. Written only by `apps/erp-api/src/services/register-sales.ts`. */
export const registerSale = pgTable(
  "register_sale",
  {
    id: id(),
    tenantId: tenantId(),
    /** `sale_note.id` in TicketYa. It is also the `source_id` of its stock movements. */
    saleNoteId: uuid("sale_note_id").notNull(),
    /** Number of the sale note, not of a SUNAT document. */
    series: text("series").notNull(),
    number: integer("number").notNull(),
    storeId: text("store_id").notNull(),
    storeName: text("store_name").notNull(),
    /** The one its goods left from. Null until its store is linked to one. */
    branchId: uuid("branch_id"),
    /** The one its goods left from. The main one of the branch may be another by now. */
    warehouseId: uuid("warehouse_id"),
    status: text("status", { enum: REGISTER_SALE_STATUSES }).notNull(),
    waitingReason: text("waiting_reason", { enum: REGISTER_SALE_WAITING_REASONS }),
    /** Clock of the register. These four are null until the sale itself arrives. */
    soldAt: instant("sold_at"),
    /** What the customer paid, in soles. */
    total: amount("total"),
    /** On the whole sale, on top of those of its lines. */
    discount: amount("discount"),
    /** Whether its prices have IGV. */
    pricesIncludeIgv: boolean("prices_include_igv"),
    /** Null when the customer took only the sale note. */
    requestedDocument: text("requested_document", { enum: ["boleta", "factura"] }),
    documentId: uuid("document_id"),
    documentProblem: text("document_problem", { enum: REGISTER_SALE_DOCUMENT_PROBLEMS }),
    /** The problem in Spanish, as the user reads it. */
    documentProblemDetail: text("document_problem_detail"),
    /** Last time its document was tried. */
    documentTriedAt: instant("document_tried_at"),
    voidedAt: instant("voided_at"),
    voidReason: text("void_reason"),
    /** Name of who voided it in TicketYa. */
    voidedBy: text("voided_by"),
    ...timestamps,
  },
  (t) => [
    unique("register_sale_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("register_sale_note_idx").on(t.tenantId, t.saleNoteId),
    index("register_sale_status_idx").on(t.tenantId, t.status, t.soldAt),
    // Read backwards by the list, which puts first those without a date.
    index("register_sale_sold_idx").on(t.tenantId, t.soldAt, t.id),
    index("register_sale_number_idx").on(t.tenantId, t.series, t.number),
    index("register_sale_waiting_idx").on(t.tenantId, t.storeId).where(sql`${t.status} = 'waiting'`),
    foreignKey({
      name: "register_sale_branch_fk",
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branch.tenantId, branch.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "register_sale_warehouse_fk",
      columns: [t.tenantId, t.warehouseId],
      foreignColumns: [warehouse.tenantId, warehouse.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "register_sale_document_fk",
      columns: [t.tenantId, t.documentId],
      foreignColumns: [salesDocument.tenantId, salesDocument.id],
    }).onDelete("restrict"),
    uniqueIndex("register_sale_document_idx").on(t.tenantId, t.documentId),
    // What `issueRequestedDocuments` looks for.
    index("register_sale_pending_idx")
      .on(t.tenantId, t.documentTriedAt)
      .where(sql`${t.status} = 'to_invoice' and ${t.requestedDocument} is not null`),
    check(
      "register_sale_status_check",
      sql`${t.status} in ('awaiting_sale', 'waiting', 'to_invoice', 'invoiced', 'void_pending', 'voided')`,
    ),
    check(
      "register_sale_invoiced_check",
      // A void one keeps the document that SUNAT did not accept.
      sql`case when ${t.status} in ('invoiced', 'void_pending') then ${t.documentId} is not null else ${t.documentId} is null or ${t.status} = 'voided' end`,
    ),
    check(
      "register_sale_problem_check",
      sql`(${t.documentProblem} is null) = (${t.documentProblemDetail} is null)
        and (${t.documentProblem} is null or (${t.status} in ('to_invoice', 'void_pending') and ${t.documentProblem} in ('customer', 'amounts', 'other', 'document')))`,
    ),
    check(
      "register_sale_waiting_check",
      sql`(${t.status} = 'waiting') = (${t.waitingReason} is not null) and (${t.waitingReason} is null or ${t.waitingReason} = 'no_branch')`,
    ),
    check(
      "register_sale_arrived_check",
      sql`num_nulls(${t.soldAt}, ${t.total}, ${t.discount}, ${t.pricesIncludeIgv}) = case ${t.status} when 'awaiting_sale' then 4 else 0 end`,
    ),
    check(
      "register_sale_void_check",
      sql`num_nulls(${t.voidedAt}, ${t.voidReason}) = case when ${t.status} in ('awaiting_sale', 'void_pending', 'voided') then 0 else 2 end`,
    ),
    check(
      "register_sale_branch_check",
      sql`${t.status} not in ('to_invoice', 'invoiced', 'void_pending') or ${t.branchId} is not null`,
    ),
    check(
      "register_sale_document_check",
      sql`${t.requestedDocument} is null or ${t.requestedDocument} in ('boleta', 'factura')`,
    ),
  ],
);

/**
 * Every document that a sale has had: `register_sale.document_id` is only the last one, or none while it waits for
 * another. A ledger.
 */
export const registerSaleDocument = pgTable(
  "register_sale_document",
  {
    id: id(),
    tenantId: tenantId(),
    registerSaleId: uuid("register_sale_id").notNull(),
    documentId: uuid("document_id").notNull(),
    ...timestamps,
  },
  (t) => [
    unique("register_sale_document_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("register_sale_document_document_idx").on(t.tenantId, t.documentId),
    index("register_sale_document_sale_idx").on(t.tenantId, t.registerSaleId),
    foreignKey({
      name: "register_sale_document_sale_fk",
      columns: [t.tenantId, t.registerSaleId],
      foreignColumns: [registerSale.tenantId, registerSale.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "register_sale_document_document_fk",
      columns: [t.tenantId, t.documentId],
      foreignColumns: [salesDocument.tenantId, salesDocument.id],
    }).onDelete("restrict"),
  ],
);

/**
 * Documents that a sale got after the backup that was restored, as TicketYa knows them. `after-restore documents` adds
 * them before the ERP opens, and its sale gets the same number instead of another one. Empty if nothing was ever restored.
 */
export const recoveredDocument = pgTable(
  "recovered_document",
  {
    id: id(),
    tenantId: tenantId(),
    /** The sale may not have come again yet, so it points to it only by its id in TicketYa. */
    saleNoteId: uuid("sale_note_id").notNull(),
    type: text("type", { enum: ["factura", "boleta", "factura_credit_note", "boleta_credit_note"] }).notNull(),
    /** Null when the sale had already lost it: TicketYa only knows the problem. */
    series: text("series"),
    number: integer("number"),
    /** Null in a credit note: TicketYa does not know it. */
    issuedAt: instant("issued_at"),
    total: amount("total").notNull(),
    /** Why it does not stand, in Spanish: the sale waits for a person, who gives it another one. Null when it stands. */
    problem: text("problem"),
    /** SUNAT had something under its number that nobody had checked. It is issued again to wait for that person, as before. */
    inConflict: boolean("in_conflict").notNull().default(false),
    /** Links of its lines that TicketYa has. Until they are all here, a product without IGV could be missing. */
    links: integer("links").notNull().default(0),
    /** The one that has the number again, or the one that the sale got instead. Null while the sale waits. */
    documentId: uuid("document_id"),
    ...timestamps,
  },
  (t) => [
    unique("recovered_document_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("recovered_document_number_idx").on(t.tenantId, t.series, t.number),
    uniqueIndex("recovered_document_problem_idx").on(t.tenantId, t.saleNoteId).where(sql`${t.number} is null`),
    index("recovered_document_document_idx").on(t.tenantId, t.documentId),
    index("recovered_document_sale_idx").on(t.tenantId, t.saleNoteId),
    foreignKey({
      name: "recovered_document_document_fk",
      columns: [t.tenantId, t.documentId],
      foreignColumns: [salesDocument.tenantId, salesDocument.id],
    }).onDelete("restrict"),
    check(
      "recovered_document_type_check",
      sql`${t.type} in ('factura', 'boleta', 'factura_credit_note', 'boleta_credit_note')`,
    ),
    check("recovered_document_number_check", sql`${t.number} > 0 and ${t.total} >= 0`),
    check(
      "recovered_document_problem_check",
      sql`num_nulls(${t.series}, ${t.number}) = 0 or (num_nulls(${t.series}, ${t.number}) = 2 and ${t.problem} is not null)`,
    ),
  ],
);

/**
 * What TicketYa has to know about a sale: that its document, or the sale, changed. One row per sale, for the last
 * change, because the message has the whole state. Triggers write it (`erp_report_register_sale`), whoever makes the
 * change; `apps/erp-api/src/services/register-sale-reports.ts` sends it and saves what TicketYa has.
 */
export const registerSaleReport = pgTable(
  "register_sale_report",
  {
    id: id(),
    tenantId: tenantId(),
    registerSaleId: uuid("register_sale_id").notNull(),
    /** When it changed, in ms, or one more than the last: it grows also after restoring an old copy of this database. */
    revision: bigint("revision", { mode: "number" }).notNull(),
    /** The last one that TicketYa has. */
    confirmedRevision: bigint("confirmed_revision", { mode: "number" }).notNull().default(0),
    /** Not before. Only counts while the last revision is not confirmed. */
    nextTryAt: instant("next_try_at").notNull().defaultNow(),
    /** Times in a row that it failed: each one waits longer. */
    tries: integer("tries").notNull().default(0),
    ...timestamps,
  },
  (t) => [
    unique("register_sale_report_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("register_sale_report_sale_idx").on(t.tenantId, t.registerSaleId),
    index("register_sale_report_due_idx")
      .on(t.tenantId, t.nextTryAt)
      .where(sql`${t.confirmedRevision} < ${t.revision}`),
    foreignKey({
      name: "register_sale_report_sale_fk",
      columns: [t.tenantId, t.registerSaleId],
      foreignColumns: [registerSale.tenantId, registerSale.id],
    }).onDelete("restrict"),
  ],
);

/**
 * Each time that someone in TicketYa linked a free-text line to a product, or said that it has none. A ledger: the
 * newest `linkedAt` of a line counts. It may come before its sale, so it points to it only by its id in TicketYa.
 */
export const registerSaleLink = pgTable(
  "register_sale_link",
  {
    /** Also the `source_line` of its stock movement: the same line may be linked, and move stock, several times. */
    id: id(),
    tenantId: tenantId(),
    messageId: uuid("message_id").notNull(),
    saleNoteId: uuid("sale_note_id").notNull(),
    itemId: uuid("item_id").notNull(),
    /** `none`: it is not a product. `other`: one that the ERP does not have. */
    source: text("source", { enum: ["erp", "none", "other"] }).notNull(),
    /** Null when it is not a product of this business, also with source `erp`. */
    productId: uuid("product_id"),
    linkedAt: instant("linked_at").notNull(),
    ...timestamps,
  },
  (t) => [
    unique("register_sale_link_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("register_sale_link_message_idx").on(t.tenantId, t.messageId),
    index("register_sale_link_item_idx").on(t.tenantId, t.saleNoteId, t.itemId, t.linkedAt, t.messageId),
    foreignKey({
      name: "register_sale_link_product_fk",
      columns: [t.tenantId, t.productId],
      foreignColumns: [product.tenantId, product.id],
    }).onDelete("restrict"),
    check(
      "register_sale_link_source_check",
      sql`${t.source} = 'erp' or (${t.source} in ('none', 'other') and ${t.productId} is null)`,
    ),
  ],
);

/** Lines of a register sale, a ledger. */
export const registerSaleItem = pgTable(
  "register_sale_item",
  {
    id: id(),
    tenantId: tenantId(),
    registerSaleId: uuid("register_sale_id").notNull(),
    /** `sale_note_item.id` in TicketYa. It is also the `source_line` of its stock movement. */
    itemId: uuid("item_id").notNull(),
    position: integer("position").notNull(),
    /** Null when it is not a product of the ERP: it moves no stock, and `problem` says why. A service has one and moves none. */
    productId: uuid("product_id"),
    /**
     * - `free_text`: typed by the seller.
     * - `other_catalog`: a product of a catalog that is not the ERP's.
     * - `unknown_product`: an ERP product that this business does not have.
     */
    problem: text("problem", { enum: ["free_text", "other_catalog", "unknown_product"] }),
    description: text("description").notNull(),
    quantity: quantity("quantity").notNull(),
    unitPrice: unitPrice("unit_price").notNull(),
    /** Of the whole line. */
    discount: amount("discount").notNull(),
    total: amount("total").notNull(),
    ...timestamps,
  },
  (t) => [
    unique("register_sale_item_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("register_sale_item_item_idx").on(t.tenantId, t.registerSaleId, t.itemId),
    uniqueIndex("register_sale_item_position_idx").on(t.tenantId, t.registerSaleId, t.position),
    index("register_sale_item_problem_idx").on(t.tenantId, t.registerSaleId).where(sql`${t.problem} is not null`),
    foreignKey({
      name: "register_sale_item_sale_fk",
      columns: [t.tenantId, t.registerSaleId],
      foreignColumns: [registerSale.tenantId, registerSale.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "register_sale_item_product_fk",
      columns: [t.tenantId, t.productId],
      foreignColumns: [product.tenantId, product.id],
    }).onDelete("restrict"),
    check(
      "register_sale_item_problem_check",
      sql`(${t.productId} is null) = (${t.problem} is not null)
        and (${t.problem} is null or ${t.problem} in ('free_text', 'other_catalog', 'unknown_product'))`,
    ),
    check(
      "register_sale_item_amount_check",
      sql`${t.position} > 0 and ${t.quantity} > 0 and least(${t.unitPrice}, ${t.discount}, ${t.total}) >= 0`,
    ),
  ],
);
