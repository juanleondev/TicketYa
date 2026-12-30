import { text } from "drizzle-orm/pg-core";
import { company } from "./company";

/** Tenant of the row. Every table has it, and a tenant exists once it has a `company`. */
export const tenantId = () =>
  text("tenant_id")
    .notNull()
    .references(() => company.tenantId, { onDelete: "restrict" });
