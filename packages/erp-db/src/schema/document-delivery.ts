import { sql } from "drizzle-orm";
import { check, foreignKey, index, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { id, timestamps } from "./columns";
import { salesDocument } from "./sales-document";
import { tenantId } from "./tenant";

/**
 * Each time a sales document was given to its customer, or could have been: printing it counts, and so does making its link. One that was given is
 * credited and never voided (R10 of docs/erp/einvoicing.md). A ledger.
 */
export const documentDelivery = pgTable(
  "document_delivery",
  {
    id: id(),
    tenantId: tenantId(),
    documentId: uuid("document_id").notNull(),
    /** On which paper, or with the link to download it. */
    method: text("method", { enum: ["a4", "80mm", "link"] }).notNull(),
    /** User id in TicketYa. */
    deliveredBy: text("delivered_by").notNull(),
    ...timestamps,
  },
  (t) => [
    index("document_delivery_document_idx").on(t.tenantId, t.documentId, t.id),
    foreignKey({
      name: "document_delivery_document_fk",
      columns: [t.tenantId, t.documentId],
      foreignColumns: [salesDocument.tenantId, salesDocument.id],
    }).onDelete("restrict"),
    check("document_delivery_method_check", sql`${t.method} in ('a4', '80mm', 'link')`),
  ],
);
