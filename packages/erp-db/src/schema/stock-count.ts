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
import { branch, warehouse } from "./branch";
import { id, instant, quantity, timestamps } from "./columns";
import { product } from "./product";
import { productFamily } from "./product-catalogs";
import { tenantId } from "./tenant";

/** `open`: people are counting. `applied`: its differences are in the stock. `cancelled`: they never will be. */
export const COUNT_STATUSES = ["open", "applied", "cancelled"] as const;

/** A physical count of a warehouse, or of one family in it, made while everyone keeps selling. */
export const stockCount = pgTable(
  "stock_count",
  {
    id: id(),
    tenantId: tenantId(),
    /** 1, 2, 3… for the whole company. */
    number: integer("number").notNull(),
    status: text("status", { enum: COUNT_STATUSES }).notNull().default("open"),
    warehouseId: uuid("warehouse_id").notNull(),
    /** Copy of the branch of the warehouse, which never changes. */
    branchId: uuid("branch_id").notNull(),
    /** Null: everything. */
    familyId: uuid("family_id"),
    note: text("note"),
    startedAt: instant("started_at").notNull(),
    /** These are user ids in TicketYa. */
    startedBy: text("started_by").notNull(),
    appliedAt: instant("applied_at"),
    appliedBy: text("applied_by"),
    cancelledAt: instant("cancelled_at"),
    cancelledBy: text("cancelled_by"),
    cancelReason: text("cancel_reason"),
    ...timestamps,
  },
  (t) => [
    unique("stock_count_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("stock_count_number_idx").on(t.tenantId, t.number),
    index("stock_count_branch_idx").on(t.tenantId, t.branchId, t.number),
    foreignKey({
      name: "stock_count_warehouse_fk",
      columns: [t.tenantId, t.warehouseId],
      foreignColumns: [warehouse.tenantId, warehouse.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "stock_count_branch_fk",
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branch.tenantId, branch.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "stock_count_family_fk",
      columns: [t.tenantId, t.familyId],
      foreignColumns: [productFamily.tenantId, productFamily.id],
    }).onDelete("restrict"),
    check(
      "stock_count_status_check",
      sql`${t.status} in ('open', 'applied', 'cancelled')
        and (${t.status} = 'applied') = (${t.appliedAt} is not null and ${t.appliedBy} is not null)
        and (${t.status} = 'cancelled') = (${t.cancelledAt} is not null and ${t.cancelledBy} is not null and ${t.cancelReason} is not null)`,
    ),
  ],
);

/** What was counted of a product. A product nobody counted has no line. */
export const stockCountLine = pgTable(
  "stock_count_line",
  {
    id: id(),
    tenantId: tenantId(),
    countId: uuid("count_id").notNull(),
    /** Copy of the warehouse of the count. */
    warehouseId: uuid("warehouse_id").notNull(),
    productId: uuid("product_id").notNull(),
    /** Copies: both may be renamed later. */
    productName: text("product_name").notNull(),
    unitName: text("unit_name").notNull(),
    /** Null when it was cleared: it counts as not counted. */
    countedQuantity: quantity("counted_quantity"),
    /** When someone had the goods in sight. The difference is with what the stock was at that moment. */
    countedAt: instant("counted_at").notNull(),
    /** User id in TicketYa. */
    countedBy: text("counted_by").notNull(),
    /** What the stock said at `countedAt`, saved when the count is applied. */
    expectedQuantity: quantity("expected_quantity"),
    /** Whether its count is open. */
    open: boolean("open").notNull().default(true),
    ...timestamps,
  },
  (t) => [
    unique("stock_count_line_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("stock_count_line_product_idx").on(t.tenantId, t.countId, t.productId),
    // Two counts of the same goods would correct the same difference twice.
    uniqueIndex("stock_count_line_open_idx")
      .on(t.tenantId, t.warehouseId, t.productId)
      .where(sql`${t.open} and ${t.countedQuantity} is not null`),
    // Which applied counts already included a movement that arrives late.
    index("stock_count_line_applied_idx")
      .on(t.tenantId, t.productId, t.countedAt)
      .where(sql`${t.expectedQuantity} is not null`),
    foreignKey({
      name: "stock_count_line_count_fk",
      columns: [t.tenantId, t.countId],
      foreignColumns: [stockCount.tenantId, stockCount.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "stock_count_line_warehouse_fk",
      columns: [t.tenantId, t.warehouseId],
      foreignColumns: [warehouse.tenantId, warehouse.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "stock_count_line_product_fk",
      columns: [t.tenantId, t.productId],
      foreignColumns: [product.tenantId, product.id],
    }).onDelete("restrict"),
    check("stock_count_line_quantity_check", sql`${t.countedQuantity} >= 0`),
  ],
);
