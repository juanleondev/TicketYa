import { sql } from "drizzle-orm";
import { boolean, check, customType, pgTable, text, unique, uniqueIndex } from "drizzle-orm/pg-core";
import { id, instant, softDelete, timestamps } from "./columns";
import { tenantId } from "./tenant";

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

/**
 * What a business signs and sends to SUNAT with. A change adds a row and soft-deletes the previous
 * one, so it is known which one signed each document.
 */
export const sunatAccount = pgTable(
  "sunat_account",
  {
    id: id(),
    tenantId: tenantId(),
    /** Secondary SOL user, without the RUC. */
    solUser: text("sol_user").notNull(),
    /** Encrypted by the API: the SOL password, the certificate and its private key. */
    secrets: bytea("secrets").notNull(),
    /** RUC of the company when it was saved. */
    ruc: text("ruc").notNull(),
    /** Whether the certificate names that RUC, as SUNAT asks. */
    namesRuc: boolean("names_ruc").notNull(),
    validFrom: instant("valid_from").notNull(),
    validTo: instant("valid_to").notNull(),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("sunat_account_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("sunat_account_current_idx").on(t.tenantId).where(sql`${t.deletedAt} is null`),
    check("sunat_account_secrets_check", sql`octet_length(${t.secrets}) <= 65536`),
  ],
);
