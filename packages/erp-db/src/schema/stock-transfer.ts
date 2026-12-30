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
import { tenantId } from "./tenant";

/** `sent`: on the road, in no warehouse. `cancelled`: it never arrived and went back to where it left. */
export const TRANSFER_STATUSES = ["sent", "received", "cancelled"] as const;
export type TransferStatus = (typeof TRANSFER_STATUSES)[number];

/** Goods that go from one warehouse to another, of the same branch or not. Its stock is in `stock_movement`. */
export const stockTransfer = pgTable(
  "stock_transfer",
  {
    id: id(),
    tenantId: tenantId(),
    /** 1, 2, 3… for the whole company: how people name it. */
    number: integer("number").notNull(),
    status: text("status", { enum: TRANSFER_STATUSES }).notNull().default("sent"),
    fromWarehouseId: uuid("from_warehouse_id").notNull(),
    toWarehouseId: uuid("to_warehouse_id").notNull(),
    /** Copies of the branches of both warehouses, which never change: they decide who reads it. */
    fromBranchId: uuid("from_branch_id").notNull(),
    toBranchId: uuid("to_branch_id").notNull(),
    note: text("note"),
    sentAt: instant("sent_at").notNull(),
    /** These are user ids in TicketYa. */
    sentBy: text("sent_by").notNull(),
    receivedAt: instant("received_at"),
    receivedBy: text("received_by"),
    /** Required when something arrived in another quantity: why. */
    receivedNote: text("received_note"),
    hasDifferences: boolean("has_differences").notNull().default(false),
    cancelledAt: instant("cancelled_at"),
    cancelledBy: text("cancelled_by"),
    cancelReason: text("cancel_reason"),
    ...timestamps,
  },
  (t) => [
    unique("stock_transfer_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("stock_transfer_number_idx").on(t.tenantId, t.number),
    index("stock_transfer_from_idx").on(t.tenantId, t.fromBranchId, t.number),
    index("stock_transfer_to_idx").on(t.tenantId, t.toBranchId, t.number),
    foreignKey({
      name: "stock_transfer_from_fk",
      columns: [t.tenantId, t.fromWarehouseId],
      foreignColumns: [warehouse.tenantId, warehouse.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "stock_transfer_to_fk",
      columns: [t.tenantId, t.toWarehouseId],
      foreignColumns: [warehouse.tenantId, warehouse.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "stock_transfer_from_branch_fk",
      columns: [t.tenantId, t.fromBranchId],
      foreignColumns: [branch.tenantId, branch.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "stock_transfer_to_branch_fk",
      columns: [t.tenantId, t.toBranchId],
      foreignColumns: [branch.tenantId, branch.id],
    }).onDelete("restrict"),
    check("stock_transfer_warehouses_check", sql`${t.fromWarehouseId} <> ${t.toWarehouseId}`),
    check(
      "stock_transfer_status_check",
      sql`(${t.status} = 'received') = (${t.receivedAt} is not null and ${t.receivedBy} is not null)
        and (${t.status} = 'cancelled') = (${t.cancelledAt} is not null and ${t.cancelledBy} is not null and ${t.cancelReason} is not null)
        and ${t.status} in ('sent', 'received', 'cancelled')`,
    ),
    check(
      "stock_transfer_differences_check",
      sql`not ${t.hasDifferences} or (${t.status} = 'received' and ${t.receivedNote} is not null)`,
    ),
  ],
);

export const stockTransferLine = pgTable(
  "stock_transfer_line",
  {
    id: id(),
    tenantId: tenantId(),
    transferId: uuid("transfer_id").notNull(),
    /** Its place in the transfer, from 1. */
    position: integer("position").notNull(),
    productId: uuid("product_id").notNull(),
    /** Copies: both may be renamed later. */
    productName: text("product_name").notNull(),
    unitName: text("unit_name").notNull(),
    /** What was sent, in that unit. */
    quantity: quantity("quantity").notNull(),
    /** What arrived: null until it is received. */
    receivedQuantity: quantity("received_quantity"),
    ...timestamps,
  },
  (t) => [
    unique("stock_transfer_line_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("stock_transfer_line_position_idx").on(t.tenantId, t.transferId, t.position),
    uniqueIndex("stock_transfer_line_product_idx").on(t.tenantId, t.transferId, t.productId),
    foreignKey({
      name: "stock_transfer_line_transfer_fk",
      columns: [t.tenantId, t.transferId],
      foreignColumns: [stockTransfer.tenantId, stockTransfer.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "stock_transfer_line_product_fk",
      columns: [t.tenantId, t.productId],
      foreignColumns: [product.tenantId, product.id],
    }).onDelete("restrict"),
    check("stock_transfer_line_quantity_check", sql`${t.quantity} > 0 and ${t.receivedQuantity} >= 0`),
  ],
);
