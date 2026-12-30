import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, pgTable, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { amount, id, instant, quantity, softDelete, timestamps } from "./columns";
import { party } from "./party";
import { purchase, purchaseLine } from "./purchase";
import { tenantId } from "./tenant";

/**
 * Goods of one purchase returned to its supplier. It never changes: a mistake is voided and typed again.
 * The currency, the warehouse and the branch are those of the purchase.
 */
export const supplierCreditNote = pgTable(
  "supplier_credit_note",
  {
    id: id(),
    tenantId: tenantId(),
    purchaseId: uuid("purchase_id").notNull(),
    /** The one of the purchase, to find a repeated document. */
    supplierId: uuid("supplier_id").notNull(),
    /** Written like those of the purchases. */
    series: text("series"),
    number: text("number").notNull(),
    /** Days in Lima. */
    issueDate: date("issue_date", { mode: "string" }).notNull(),
    /** When the goods left. */
    returnedDate: date("returned_date", { mode: "string" }).notNull(),
    base: amount("base").notNull(),
    /** The part of `base` that pays IGV. */
    taxableBase: amount("taxable_base").notNull(),
    igv: amount("igv").notNull(),
    total: amount("total").notNull(),
    /** User ids in TicketYa. */
    createdBy: text("created_by").notNull(),
    voidedAt: instant("voided_at"),
    voidedBy: text("voided_by"),
    voidReason: text("void_reason"),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("supplier_credit_note_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("supplier_credit_note_document_idx")
      .on(t.tenantId, t.supplierId, sql`coalesce(${t.series}, '')`, t.number)
      .where(sql`${t.deletedAt} is null and ${t.voidedAt} is null`),
    index("supplier_credit_note_purchase_idx").on(t.tenantId, t.purchaseId),
    foreignKey({
      name: "supplier_credit_note_purchase_fk",
      columns: [t.tenantId, t.purchaseId],
      foreignColumns: [purchase.tenantId, purchase.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "supplier_credit_note_supplier_fk",
      columns: [t.tenantId, t.supplierId],
      foreignColumns: [party.tenantId, party.id],
    }).onDelete("restrict"),
    check("supplier_credit_note_void_check", sql`num_nulls(${t.voidedAt}, ${t.voidedBy}, ${t.voidReason}) in (0, 3)`),
    check(
      "supplier_credit_note_amounts_check",
      sql`${t.taxableBase} between 0 and ${t.base} and ${t.igv} >= 0 and ${t.total} = ${t.base} + ${t.igv}`,
    ),
  ],
);

/** Append-only. What it is and what it cost is in the line of the purchase. */
export const supplierCreditNoteLine = pgTable(
  "supplier_credit_note_line",
  {
    id: id(),
    tenantId: tenantId(),
    creditNoteId: uuid("credit_note_id").notNull(),
    purchaseLineId: uuid("purchase_line_id").notNull(),
    quantity: quantity("quantity").notNull(),
    ...timestamps,
  },
  (t) => [
    unique("supplier_credit_note_line_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("supplier_credit_note_line_note_idx").on(t.tenantId, t.creditNoteId, t.purchaseLineId),
    index("supplier_credit_note_line_purchase_idx").on(t.tenantId, t.purchaseLineId),
    foreignKey({
      name: "supplier_credit_note_line_note_fk",
      columns: [t.tenantId, t.creditNoteId],
      foreignColumns: [supplierCreditNote.tenantId, supplierCreditNote.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "supplier_credit_note_line_purchase_fk",
      columns: [t.tenantId, t.purchaseLineId],
      foreignColumns: [purchaseLine.tenantId, purchaseLine.id],
    }).onDelete("restrict"),
    check("supplier_credit_note_line_quantity_check", sql`${t.quantity} > 0`),
  ],
);
