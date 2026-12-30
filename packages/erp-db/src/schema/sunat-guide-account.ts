import { sql } from "drizzle-orm";
import { check, pgTable, text, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { bytea, id, softDelete, timestamps } from "./columns";
import { tenantId } from "./tenant";

/**
 * What a business enters SUNAT's service of guides with, besides its `sunat_account`. Apart from it
 * because a change there makes the documents that wait be signed again. A change adds a row and
 * soft-deletes the previous one.
 */
export const sunatGuideAccount = pgTable(
  "sunat_guide_account",
  {
    id: id(),
    tenantId: tenantId(),
    /** SUNAT's `client_id`. */
    clientId: text("client_id").notNull(),
    /** Encrypted by the API: the `client_secret`. */
    secrets: bytea("secrets").notNull(),
    /** RUC of the company when it was saved. */
    ruc: text("ruc").notNull(),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("sunat_guide_account_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("sunat_guide_account_current_idx").on(t.tenantId).where(sql`${t.deletedAt} is null`),
    check("sunat_guide_account_secrets_check", sql`octet_length(${t.secrets}) <= 4096`),
  ],
);
