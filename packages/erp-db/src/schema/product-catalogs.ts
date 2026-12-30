import { sql } from "drizzle-orm";
import { check, foreignKey, pgTable, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id, softDelete, timestamps } from "./columns";
import { tenantId } from "./tenant";

/** First level of the product classification: "Rodamientos". */
export const productFamily = pgTable(
  "product_family",
  { id: id(), tenantId: tenantId(), name: text("name").notNull(), ...timestamps, ...softDelete },
  (t) => [
    unique("product_family_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("product_family_name_idx").on(t.tenantId, sql`lower(${t.name})`).where(sql`${t.deletedAt} is null`),
  ],
);

/** Second level, inside a family. Its family never changes: products store both. */
export const productGroup = pgTable(
  "product_group",
  {
    id: id(),
    tenantId: tenantId(),
    familyId: uuid("family_id").notNull(),
    name: text("name").notNull(),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("product_group_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("product_group_name_idx")
      .on(t.tenantId, t.familyId, sql`lower(${t.name})`)
      .where(sql`${t.deletedAt} is null`),
    foreignKey({
      name: "product_group_family_fk",
      columns: [t.tenantId, t.familyId],
      foreignColumns: [productFamily.tenantId, productFamily.id],
    }).onDelete("restrict"),
  ],
);

export const brand = pgTable(
  "brand",
  { id: id(), tenantId: tenantId(), name: text("name").notNull(), ...timestamps, ...softDelete },
  (t) => [
    unique("brand_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("brand_name_idx").on(t.tenantId, sql`lower(${t.name})`).where(sql`${t.deletedAt} is null`),
  ],
);

/** How a product is counted. Several may share a SUNAT code. */
export const unit = pgTable(
  "unit",
  {
    id: id(),
    tenantId: tenantId(),
    name: text("name").notNull(),
    /** SUNAT Catalog 03 (UN/ECE Recommendation 20): NIU, KGM, MTR... */
    sunatCode: text("sunat_code").notNull(),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("unit_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("unit_name_idx").on(t.tenantId, sql`lower(${t.name})`).where(sql`${t.deletedAt} is null`),
    check("unit_sunat_code_check", sql`${t.sunatCode} ~ '^[A-Z0-9]{2,3}$'`),
  ],
);
