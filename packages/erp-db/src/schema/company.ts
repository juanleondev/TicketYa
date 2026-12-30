import { sql } from "drizzle-orm";
import { boolean, check, pgTable, text, unique } from "drizzle-orm/pg-core";
import { id, softDelete, timestamps } from "./columns";

/** The business of a tenant (one RUC) and the root every other table points to. */
export const company = pgTable(
  "company",
  {
    id: id(),
    /** Organization id in TicketYa. Unique forever, also after a soft delete: all tables reference it. */
    tenantId: text("tenant_id").notNull().unique("company_tenant_key"),
    ruc: text("ruc").notNull(),
    legalName: text("legal_name").notNull(),
    /** Fiscal address. */
    address: text("address"),
    /** INEI code of the district, 6 digits. */
    ubigeo: text("ubigeo"),
    /** Whether stock may go below zero, with a warning. Otherwise what would take it there is refused. */
    allowNegativeStock: boolean("allow_negative_stock").notNull().default(true),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("company_tenant_id_key").on(t.tenantId, t.id),
    check("company_ruc_check", sql`${t.ruc} ~ '^[0-9]{11}$'`),
    check("company_ubigeo_check", sql`${t.ubigeo} ~ '^[0-9]{6}$'`),
  ],
);
