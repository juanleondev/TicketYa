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
  },
  (t) => [index("sale_note_payment_note_idx").on(t.saleNoteId)],
);
