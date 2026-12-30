import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, integer, pgTable, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { branch } from "./branch";
import { id, softDelete, timestamps } from "./columns";
import { tenantId } from "./tenant";

export const DOCUMENT_TYPES = [
  "factura",
  "boleta",
  "factura_credit_note",
  "boleta_credit_note",
  "despatch_guide",
] as const;

/**
 * Series and next number of a branch for one type of SUNAT document. Once it has given a number, a
 * trigger refuses to delete it, to lower its numbers or to change its series, type or branch.
 */
export const documentSeries = pgTable(
  "document_series",
  {
    id: id(),
    tenantId: tenantId(),
    branchId: uuid("branch_id").notNull(),
    type: text("type", { enum: DOCUMENT_TYPES }).notNull(),
    series: text("series").notNull(),
    /** One more than the largest number SUNAT accepts when the series is used up. */
    nextNumber: integer("next_number").notNull().default(1),
    /** Last number given to a document; null while unused. */
    lastNumber: integer("last_number"),
    /** The one used for new documents. */
    active: boolean("active").notNull().default(true),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("document_series_tenant_id_key").on(t.tenantId, t.id),
    // Also counts deleted rows: creating a deleted series again restores its row, perhaps in another branch.
    uniqueIndex("document_series_series_idx").on(t.tenantId, t.series),
    uniqueIndex("document_series_active_idx")
      .on(t.tenantId, t.branchId, t.type)
      .where(sql`${t.active} and ${t.deletedAt} is null`),
    foreignKey({
      name: "document_series_branch_fk",
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branch.tenantId, branch.id],
    }).onDelete("restrict"),
    check(
      "document_series_format_check",
      sql`${t.series} ~ '^[A-Z][0-9A-Z]{3}$' and left(${t.series}, 1) = case ${t.type}
        when 'factura' then 'F' when 'factura_credit_note' then 'F'
        when 'boleta' then 'B' when 'boleta_credit_note' then 'B'
        when 'despatch_guide' then 'T' else '' end`,
    ),
    check("document_series_number_check", sql`${t.nextNumber} between 1 and 100000000 and ${t.lastNumber} >= 1`),
    check("document_series_last_check", sql`${t.lastNumber} < ${t.nextNumber}`),
  ],
);
