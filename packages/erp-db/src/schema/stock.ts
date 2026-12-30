import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, pgTable, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { warehouse } from "./branch";
import { id, instant, quantity, timestamps, unitPrice } from "./columns";
import { product } from "./product";
import { tenantId } from "./tenant";

/** Why stock moved. The first ones only go in, the next ones only go out, and the last ones may do both. */
export const STOCK_REASONS = [
  "purchase",
  "sale_return",
  "transfer_in",
  "sale",
  "purchase_return",
  "transfer_out",
  "adjustment",
  "count",
] as const;
export type StockReason = (typeof STOCK_REASONS)[number];

/** What moves stock, usually named like its table. An area that adds one adds it here. */
export const STOCK_SOURCES = [
  "purchase",
  "supplier_credit_note",
  "sales_document",
  "credit_note",
  "despatch_guide",
  "sale_note",
  "transfer",
  "adjustment",
  "stock_count",
] as const;
export type StockSourceType = (typeof STOCK_SOURCES)[number];

/**
 * Everything that went in or out of a warehouse. Append-only: a mistake is corrected with the opposite
 * movement. Written only by `apps/erp-api/src/services/stock.ts`.
 */
export const stockMovement = pgTable(
  "stock_movement",
  {
    id: id(),
    tenantId: tenantId(),
    productId: uuid("product_id").notNull(),
    /** Its branch is the one of the movement, and never changes. */
    warehouseId: uuid("warehouse_id").notNull(),
    /** 1, 2, 3… for each product and warehouse, in the order the balance changed. */
    sequence: integer("sequence").notNull(),
    /** Positive when it came in, negative when it went out. */
    quantity: quantity("quantity").notNull(),
    /** What was left after this movement. */
    balance: quantity("balance").notNull(),
    /** Soles without IGV, when it is known. Not every role may see it. */
    unitCost: unitPrice("unit_cost"),
    /** Copies: a unit may be renamed later. */
    unitName: text("unit_name").notNull(),
    unitSunatCode: text("unit_sunat_code").notNull(),
    reason: text("reason", { enum: STOCK_REASONS }).notNull(),
    /** The document that moved it, and which of its lines. */
    sourceType: text("source_type", { enum: STOCK_SOURCES }).notNull(),
    sourceId: text("source_id").notNull(),
    sourceLine: text("source_line").notNull(),
    /** The movement this one undoes. */
    reversesId: uuid("reverses_id"),
    /** When the goods moved, which may be before it was recorded: a sale made offline. */
    occurredAt: instant("occurred_at").notNull(),
    /** User id in TicketYa; null when the system did it. */
    userId: text("user_id"),
    ...timestamps,
  },
  (t) => [
    unique("stock_movement_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("stock_movement_sequence_idx").on(t.tenantId, t.productId, t.warehouseId, t.sequence),
    // A line moves stock once: again only to undo it, also once. A transfer line goes out and comes in.
    uniqueIndex("stock_movement_source_idx")
      .on(t.tenantId, t.sourceType, t.sourceId, t.sourceLine, t.reason)
      .where(sql`${t.reversesId} is null`),
    uniqueIndex("stock_movement_reverses_idx").on(t.tenantId, t.reversesId),
    foreignKey({
      name: "stock_movement_product_fk",
      columns: [t.tenantId, t.productId],
      foreignColumns: [product.tenantId, product.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "stock_movement_warehouse_fk",
      columns: [t.tenantId, t.warehouseId],
      foreignColumns: [warehouse.tenantId, warehouse.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "stock_movement_reverses_fk",
      columns: [t.tenantId, t.reversesId],
      foreignColumns: [t.tenantId, t.id],
    }).onDelete("restrict"),
    check("stock_movement_quantity_check", sql`${t.quantity} <> 0`),
    // The opposite sign when it undoes another one.
    check(
      "stock_movement_reason_check",
      sql`case
        when ${t.reason} in ('purchase', 'sale_return', 'transfer_in') then (${t.quantity} > 0) = (${t.reversesId} is null)
        when ${t.reason} in ('sale', 'purchase_return', 'transfer_out') then (${t.quantity} < 0) = (${t.reversesId} is null)
        else ${t.reason} in ('adjustment', 'count') end`,
    ),
    check("stock_movement_sequence_check", sql`${t.sequence} > 0`),
    check("stock_movement_cost_check", sql`${t.unitCost} >= 0`),
  ],
);

/** What is left of a product in a warehouse: always the sum of its movements, and saved with them. */
export const stockBalance = pgTable(
  "stock_balance",
  {
    id: id(),
    tenantId: tenantId(),
    productId: uuid("product_id").notNull(),
    warehouseId: uuid("warehouse_id").notNull(),
    /** Below zero when more was sold than recorded as bought. */
    quantity: quantity("quantity").notNull().default("0"),
    /** `sequence` of its last movement. */
    lastSequence: integer("last_sequence").notNull().default(0),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("stock_balance_product_idx").on(t.tenantId, t.productId, t.warehouseId),
    index("stock_balance_warehouse_idx").on(t.tenantId, t.warehouseId),
    foreignKey({
      name: "stock_balance_product_fk",
      columns: [t.tenantId, t.productId],
      foreignColumns: [product.tenantId, product.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "stock_balance_warehouse_fk",
      columns: [t.tenantId, t.warehouseId],
      foreignColumns: [warehouse.tenantId, warehouse.id],
    }).onDelete("restrict"),
  ],
);
