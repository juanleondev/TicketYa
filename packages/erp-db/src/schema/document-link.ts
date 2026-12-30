import { sql } from "drizzle-orm";
import { check, foreignKey, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id, softDelete, timestamps } from "./columns";
import { salesDocument } from "./sales-document";
import { tenantId } from "./tenant";

/**
 * Where a customer downloads a sales document without an account (R22 of docs/erp/einvoicing.md). Whoever has the token
 * sees that document and nothing else. Turning it off soft-deletes it, and the next one has another token.
 */
export const documentLink = pgTable(
  "document_link",
  {
    id: id(),
    tenantId: tenantId(),
    documentId: uuid("document_id").notNull(),
    /** Random, and signed so that a made-up one is refused without a query: `newToken` of the API. */
    token: text("token").notNull(),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    uniqueIndex("document_link_current_idx").on(t.tenantId, t.documentId).where(sql`${t.deletedAt} is null`),
    // The token goes first: whoever opens the link does not say which business it is of.
    uniqueIndex("document_link_token_idx").on(t.token, t.tenantId).where(sql`${t.deletedAt} is null`),
    foreignKey({
      name: "document_link_document_fk",
      columns: [t.tenantId, t.documentId],
      foreignColumns: [salesDocument.tenantId, salesDocument.id],
    }).onDelete("restrict"),
    check("document_link_token_check", sql`length(${t.token}) = 43`),
  ],
);
