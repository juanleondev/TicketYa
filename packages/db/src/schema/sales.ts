import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { organization, user } from "./auth";
import { product } from "./catalog";
import { cents, id, tenantId, timestamps } from "./columns";
import { register, store } from "./tenancy";

export const paymentMethod = sqliteTable("payment_method", {
  id: id(),
  tenantId: tenantId().references(() => organization.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["cash", "wallet", "card", "transfer", "other"] }).notNull(),
  requiresReference: integer("requires_reference", { mode: "boolean" }).notNull().default(false),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  ...timestamps,
});

export const customer = sqliteTable(
  "customer",
  {
    id: id(),
    tenantId: tenantId().references(() => organization.id, { onDelete: "cascade" }),
    docType: text("doc_type", { enum: ["dni", "ruc", "ce", "passport"] }),
    docNumber: text("doc_number"),
    name: text("name"),
    phone: text("phone"),
    email: text("email"),
    ...timestamps,
  },
  (t) => [uniqueIndex("customer_doc_idx").on(t.tenantId, t.docType, t.docNumber)],
);

export const exportBatch = sqliteTable(
  "export_batch",
  {
    id: id(),
    tenantId: tenantId().references(() => organization.id, { onDelete: "cascade" }),
    requestedBy: text("requested_by")
      .notNull()
      .references(() => user.id),
    filters: text("filters", { mode: "json" }).notNull(),
    status: text("status", { enum: ["pending", "ready", "failed"] })
      .notNull()
      .default("pending"),
    /** R2 object key of the generated .xlsx file. */
    fileKey: text("file_key"),
    noteCount: integer("note_count").notNull().default(0),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  },
  (t) => [index("export_batch_tenant_idx").on(t.tenantId, t.createdAt)],
);

/** Pre-receipt issued by a register. Not a tax document. */
export const saleNote = sqliteTable(
  "sale_note",
  {
    /** UUIDv7 generated on the device. */
    id: id(),
    tenantId: tenantId().references(() => organization.id, { onDelete: "cascade" }),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id),
    registerId: text("register_id")
      .notNull()
      .references(() => register.id),
    series: text("series").notNull(),
    number: integer("number").notNull(),
    sellerId: text("seller_id")
      .notNull()
      .references(() => user.id),
    customerId: text("customer_id").references(() => customer.id),
    // Customer snapshot as printed on the ticket.
    customerDocType: text("customer_doc_type"),
    customerDocNumber: text("customer_doc_number"),
    customerName: text("customer_name"),
    /** Tax document the customer asked for; the ERP issues it. Null: only the sale note. */
    requestedDocument: text("requested_document", { enum: ["boleta", "factura"] }),
    subtotal: cents("subtotal"),
    itemsDiscount: cents("items_discount"),
    discount: cents("discount"),
    total: cents("total"),
    tendered: integer("tendered"),
    note: text("note"),
    status: text("status", { enum: ["issued", "voided"] })
      .notNull()
      .default("issued"),
    /** Device clock at issue time. */
    issuedAt: integer("issued_at", { mode: "timestamp_ms" }).notNull(),
    /** Server clock when the note was synced. */
    receivedAt: integer("received_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    voidedAt: integer("voided_at", { mode: "timestamp_ms" }),
    voidedBy: text("voided_by").references(() => user.id),
    voidReason: text("void_reason"),
    exportedAt: integer("exported_at", { mode: "timestamp_ms" }),
    exportBatchId: text("export_batch_id").references(() => exportBatch.id),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("sale_note_number_idx").on(t.tenantId, t.series, t.number),
    index("sale_note_issued_idx").on(t.tenantId, t.issuedAt),
    index("sale_note_seller_idx").on(t.tenantId, t.sellerId, t.issuedAt),
  ],
);

/**
 * The last `document.status` that the ERP sent of a sale: its boleta or factura, and its void at
 * SUNAT. Only for sales of a business with the ERP. Rows are never deleted.
 */
export const saleDocument = sqliteTable(
  "sale_document",
  {
    saleNoteId: text("sale_note_id")
      .primaryKey()
      .references(() => saleNote.id),
    tenantId: tenantId().references(() => organization.id),
    /** Of the message. An older one never replaces it. */
    revision: integer("revision").notNull(),
    /** `document.state` of the message, to filter by it. Null when the sale has no document. */
    state: text("state"),
    /** Everything the message says (`DocumentStatusV1` of `@ticketya/contracts`). */
    status: text("status", { mode: "json" }).notNull(),
    ...timestamps,
  },
  (t) => [index("sale_document_state_idx").on(t.tenantId, t.state)],
);

/**
 * Sale that a register sent with a number another sale already has: the register was activated in a
 * second device while the first one had sales to send. It is not a sale note, so it counts nowhere
 * and does not go to the ERP, until a person records or discards it. Rows are never deleted.
 */
export const heldSaleNote = sqliteTable(
  "held_sale_note",
  {
    /** Id of the sale, which its `sale_note` keeps once recorded. */
    id: id(),
    tenantId: tenantId().references(() => organization.id),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id),
    registerId: text("register_id")
      .notNull()
      .references(() => register.id),
    /** As printed on the ticket. */
    series: text("series").notNull(),
    number: integer("number").notNull(),
    sellerId: text("seller_id")
      .notNull()
      .references(() => user.id),
    total: cents("total"),
    issuedAt: integer("issued_at", { mode: "timestamp_ms" }).notNull(),
    /** Everything the register sent (`SaleNoteInput`). */
    data: text("data", { mode: "json" }).notNull(),
    /** Null until a person decides. A discarded one can still be recorded. */
    resolution: text("resolution", { enum: ["recorded", "discarded"] }),
    resolvedAt: integer("resolved_at", { mode: "timestamp_ms" }),
    resolvedBy: text("resolved_by").references(() => user.id),
    discardReason: text("discard_reason"),
    ...timestamps,
  },
  (t) => [index("held_sale_note_resolution_idx").on(t.tenantId, t.resolution, t.issuedAt)],
);

export const saleNoteItem = sqliteTable(
  "sale_note_item",
  {
    id: id(),
    tenantId: tenantId(),
    saleNoteId: text("sale_note_id")
      .notNull()
      .references(() => saleNote.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    /** Null for free-text items typed by the seller. */
    productId: text("product_id").references(() => product.id),
    description: text("description").notNull(),
    quantity: real("quantity").notNull(),
    unitPrice: cents("unit_price"),
    discount: cents("discount"),
    total: cents("total"),
    isUnlisted: integer("is_unlisted", { mode: "boolean" }).notNull().default(false),
    reconciledProductId: text("reconciled_product_id").references(() => product.id),
    reconciledBy: text("reconciled_by").references(() => user.id),
    reconciledAt: integer("reconciled_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    index("sale_note_item_note_idx").on(t.saleNoteId),
    index("sale_note_item_unlisted_idx").on(t.tenantId, t.isUnlisted, t.reconciledAt),
  ],
);

export const saleNotePayment = sqliteTable(
  "sale_note_payment",
  {
    id: id(),
    tenantId: tenantId(),
    saleNoteId: text("sale_note_id")
      .notNull()
      .references(() => saleNote.id, { onDelete: "cascade" }),
    paymentMethodId: text("payment_method_id")
      .notNull()
      .references(() => paymentMethod.id),
    /** Name snapshot so exports keep the label even if the method is renamed. */
    paymentMethodName: text("payment_method_name").notNull(),
    amount: cents("amount"),
    reference: text("reference"),
    /**
     * Photo of the payment proof (`payment_voucher.id`). Not a foreign key: the
     * register may push the note before the photo is uploaded.
     */
    voucherId: text("voucher_id"),
  },
  (t) => [index("sale_note_payment_note_idx").on(t.saleNoteId)],
);

/**
 * Photo of a payment proof (the Yape, Plin or bank transfer screen the customer
 * shows). Uploaded on its own, before or after the sale note that uses it.
 */
export const paymentVoucher = sqliteTable(
  "payment_voucher",
  {
    /** UUIDv7 generated by the device that took the photo. */
    id: id(),
    tenantId: tenantId().references(() => organization.id, { onDelete: "cascade" }),
    registerId: text("register_id")
      .notNull()
      .references(() => register.id),
    /** `register`: taken on the register itself; `phone`: sent by its linked phone. */
    source: text("source", { enum: ["register", "phone"] }).notNull(),
    /** R2 object key. */
    fileKey: text("file_key").notNull(),
    contentType: text("content_type").notNull(),
    size: integer("size").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [index("payment_voucher_register_idx").on(t.tenantId, t.registerId, t.createdAt)],
);
