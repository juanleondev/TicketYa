import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { amount, id, softDelete, timestamps, unitPrice } from "./columns";
import { party } from "./party";
import { brand, productFamily, productGroup, unit } from "./product-catalogs";
import { tenantId } from "./tenant";

/**
 * What the business buys and sells, the same in every branch. A new column that the registers must get
 * also goes in the trigger `erp_mark_change` (migration `catalog_changes`). Deactivated, not deleted, once it was
 * used. Text lengths are those of the catalog message to TicketYa (`@ticketya/contracts`).
 */
export const product = pgTable(
  "product",
  {
    id: id(),
    tenantId: tenantId(),
    /** Internal code: a number of the company, given by the API and never reused. */
    code: integer("code").notNull(),
    /** Commercial code, the one people know the product by. */
    sku: text("sku"),
    /** The one it had before, so that it is still found by it. */
    previousCode: text("previous_code"),
    barcode: text("barcode"),
    /** Description, as documents print it. */
    name: text("name").notNull(),
    familyId: uuid("family_id"),
    /** Always of `familyId`: the API checks it. */
    groupId: uuid("group_id"),
    brandId: uuid("brand_id"),
    /** Stock is counted in it, so it stays once the product was used. */
    unitId: uuid("unit_id").notNull(),
    igvType: text("igv_type", { enum: ["taxed", "exempt", "unaffected"] })
      .notNull()
      .default("taxed"),
    /** Soles with IGV. Null: the price is agreed in each sale. */
    listPrice: amount("list_price"),
    minPrice: amount("min_price"),
    /** Who it is usually bought from. */
    supplierId: uuid("supplier_id"),
    /** SUNAT product code (Catalog 25). */
    sunatCode: text("sunat_code"),
    active: boolean("active").notNull().default(true),
    /** Cost of the last purchase, without IGV. Written only by purchases; not every role may see it. */
    lastCostPen: unitPrice("last_cost_pen"),
    lastCostUsd: unitPrice("last_cost_usd"),
    /** Description and codes, normalized with `@ticketya/search`. Written by the API. */
    searchText: text("search_text").notNull(),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("product_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("product_code_idx").on(t.tenantId, t.code),
    // Only among active ones: an old product may keep the code its replacement uses now.
    uniqueIndex("product_sku_idx")
      .on(t.tenantId, sql`lower(${t.sku})`)
      .where(sql`${t.active} and ${t.deletedAt} is null`),
    uniqueIndex("product_barcode_idx")
      .on(t.tenantId, sql`lower(${t.barcode})`)
      .where(sql`${t.active} and ${t.deletedAt} is null`),
    index("product_name_idx").on(t.tenantId, sql`${t.name} collate "es-x-icu"`, t.id),
    foreignKey({
      name: "product_family_fk",
      columns: [t.tenantId, t.familyId],
      foreignColumns: [productFamily.tenantId, productFamily.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "product_group_fk",
      columns: [t.tenantId, t.groupId],
      foreignColumns: [productGroup.tenantId, productGroup.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "product_brand_fk",
      columns: [t.tenantId, t.brandId],
      foreignColumns: [brand.tenantId, brand.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "product_unit_fk",
      columns: [t.tenantId, t.unitId],
      foreignColumns: [unit.tenantId, unit.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "product_supplier_fk",
      columns: [t.tenantId, t.supplierId],
      foreignColumns: [party.tenantId, party.id],
    }).onDelete("restrict"),
    check("product_code_check", sql`${t.code} > 0`),
    check("product_group_check", sql`${t.groupId} is null or ${t.familyId} is not null`),
    check("product_igv_type_check", sql`${t.igvType} in ('taxed', 'exempt', 'unaffected')`),
    check("product_price_check", sql`${t.listPrice} > 0 and ${t.minPrice} > 0 and ${t.minPrice} <= ${t.listPrice}`),
    check("product_sunat_code_check", sql`${t.sunatCode} ~ '^[0-9]{8}$'`),
    check("product_cost_check", sql`${t.lastCostPen} >= 0 and ${t.lastCostUsd} >= 0`),
  ],
);
