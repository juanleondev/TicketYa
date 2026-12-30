import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, pgTable, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id, softDelete, timestamps } from "./columns";
import { tenantId } from "./tenant";

/** A place of the company that sells or keeps goods. Deactivated, not deleted, once it was used. */
export const branch = pgTable(
  "branch",
  {
    id: id(),
    tenantId: tenantId(),
    name: text("name").notNull(),
    address: text("address"),
    /** INEI code of the district, 6 digits. */
    ubigeo: text("ubigeo"),
    phone: text("phone"),
    /** Code of the address in the company's RUC, 4 digits. `0000` is the fiscal address. */
    establishmentCode: text("establishment_code").notNull(),
    /** Store in TicketYa whose sales belong to this branch. */
    storeId: text("store_id"),
    active: boolean("active").notNull().default(true),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("branch_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("branch_name_idx").on(t.tenantId, sql`lower(${t.name})`).where(sql`${t.deletedAt} is null`),
    uniqueIndex("branch_establishment_idx").on(t.tenantId, t.establishmentCode).where(sql`${t.deletedAt} is null`),
    uniqueIndex("branch_store_idx").on(t.tenantId, t.storeId).where(sql`${t.deletedAt} is null`),
    check("branch_ubigeo_check", sql`${t.ubigeo} ~ '^[0-9]{6}$'`),
    check("branch_establishment_check", sql`${t.establishmentCode} ~ '^[0-9]{4}$'`),
  ],
);

/** Where a branch keeps its stock. Its branch never changes. */
export const warehouse = pgTable(
  "warehouse",
  {
    id: id(),
    tenantId: tenantId(),
    branchId: uuid("branch_id").notNull(),
    name: text("name").notNull(),
    /** Where the sales of the branch take stock from. Every branch has exactly one. */
    isDefault: boolean("is_default").notNull().default(false),
    active: boolean("active").notNull().default(true),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("warehouse_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("warehouse_name_idx")
      .on(t.tenantId, t.branchId, sql`lower(${t.name})`)
      .where(sql`${t.deletedAt} is null`),
    uniqueIndex("warehouse_default_idx")
      .on(t.tenantId, t.branchId)
      .where(sql`${t.isDefault} and ${t.deletedAt} is null`),
    foreignKey({
      name: "warehouse_branch_fk",
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branch.tenantId, branch.id],
    }).onDelete("restrict"),
    check("warehouse_default_check", sql`${t.active} or not ${t.isDefault}`),
  ],
);
