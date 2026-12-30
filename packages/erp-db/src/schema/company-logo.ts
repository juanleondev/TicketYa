import { sql } from "drizzle-orm";
import { check, customType, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { id, softDelete, timestamps } from "./columns";
import { tenantId } from "./tenant";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

/** Logo for printed documents. Replacing it soft-deletes the previous row, so none is lost. */
export const companyLogo = pgTable(
  "company_logo",
  {
    id: id(),
    tenantId: tenantId(),
    contentType: text("content_type").notNull(),
    data: bytea("data").notNull(),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    uniqueIndex("company_logo_current_idx").on(t.tenantId).where(sql`${t.deletedAt} is null`),
    check("company_logo_size_check", sql`octet_length(${t.data}) <= 262144`),
  ],
);
