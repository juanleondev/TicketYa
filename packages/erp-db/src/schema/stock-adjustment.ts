import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, pgTable, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { branch, warehouse } from "./branch";
import { id, quantity, timestamps } from "./columns";
import { product } from "./product";
import { tenantId } from "./tenant";

/** Stock corrected by hand, and why. Append-only: a mistake is corrected with the opposite adjustment. */
export const stockAdjustment = pgTable(
  "stock_adjustment",
  {
    id: id(),
    tenantId: tenantId(),
    /** 1, 2, 3… for the whole company. */
    number: integer("number").notNull(),
    warehouseId: uuid("warehouse_id").notNull(),
    /** Copy of the branch of the warehouse, which never changes. */
    branchId: uuid("branch_id").notNull(),
    reason: text("reason").notNull(),
    /** User id in TicketYa. */
    createdBy: text("created_by").notNull(),
    ...timestamps,
  },
  (t) => [
    unique("stock_adjustment_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("stock_adjustment_number_idx").on(t.tenantId, t.number),
    index("stock_adjustment_branch_idx").on(t.tenantId, t.branchId, t.number),
    foreignKey({
      name: "stock_adjustment_warehouse_fk",
      columns: [t.tenantId, t.warehouseId],
      foreignColumns: [warehouse.tenantId, warehouse.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "stock_adjustment_branch_fk",
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branch.tenantId, branch.id],
    }).onDelete("restrict"),
  ],
);

export const stockAdjustmentLine = pgTable(
  "stock_adjustment_line",
  {
    id: id(),
    tenantId: tenantId(),
    adjustmentId: uuid("adjustment_id").notNull(),
    position: integer("position").notNull(),
    productId: uuid("product_id").notNull(),
    /** Copies: both may be renamed later. */
    productName: text("product_name").notNull(),
    unitName: text("unit_name").notNull(),
    /** Positive when it adds, negative when it takes away. */
    quantity: quantity("quantity").notNull(),
    ...timestamps,
  },
  (t) => [
    unique("stock_adjustment_line_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("stock_adjustment_line_product_idx").on(t.tenantId, t.adjustmentId, t.productId),
    foreignKey({
      name: "stock_adjustment_line_adjustment_fk",
      columns: [t.tenantId, t.adjustmentId],
      foreignColumns: [stockAdjustment.tenantId, stockAdjustment.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "stock_adjustment_line_product_fk",
      columns: [t.tenantId, t.productId],
      foreignColumns: [product.tenantId, product.id],
    }).onDelete("restrict"),
    check("stock_adjustment_line_quantity_check", sql`${t.quantity} <> 0`),
  ],
);
