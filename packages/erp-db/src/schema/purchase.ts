import { sql } from "drizzle-orm";
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  numeric,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { branch, warehouse } from "./branch";
import { amount, exchangeRateValue, id, instant, quantity, softDelete, timestamps, unitPrice } from "./columns";
import { party } from "./party";
import { product } from "./product";
import { tenantId } from "./tenant";

export const PURCHASE_STATUSES = ["draft", "registered", "void"] as const;
/** What the supplier gave. `other`: a paper without tax value. */
export const PURCHASE_DOCUMENT_TYPES = ["factura", "boleta", "other"] as const;

/**
 * Goods bought from a supplier. A draft is incomplete and moves nothing; it is the only one that can be
 * changed or soft-deleted. A registered one is never changed: a mistake is voided and typed again.
 * Amounts are in `currency`, and a draft has no totals.
 */
export const purchase = pgTable(
  "purchase",
  {
    id: id(),
    tenantId: tenantId(),
    /** The one of its warehouse. */
    branchId: uuid("branch_id").notNull(),
    warehouseId: uuid("warehouse_id").notNull(),
    supplierId: uuid("supplier_id"),
    status: text("status", { enum: PURCHASE_STATUSES }).notNull(),
    documentType: text("document_type", { enum: PURCHASE_DOCUMENT_TYPES }).notNull(),
    /** Of the supplier's document. The API writes both always in the same way, so that a repeated one is found. */
    series: text("series"),
    number: text("number"),
    /** Days in Lima. */
    issueDate: date("issue_date", { mode: "string" }),
    receivedDate: date("received_date", { mode: "string" }),
    /** Days to pay from the issue date. 0: cash. */
    paymentTermDays: integer("payment_term_days").notNull().default(0),
    currency: text("currency", { enum: ["PEN", "USD"] }).notNull(),
    /** Soles per dollar it was registered with. Only in dollars. */
    exchangeRate: exchangeRateValue("exchange_rate"),
    /** Of the whole document, without IGV. */
    discount: amount("discount").notNull().default("0.00"),
    /** Percentage on its issue date. */
    igvRate: numeric("igv_rate", { precision: 4, scale: 2 }),
    /** Without IGV, after the discount. `taxableBase` is the part that pays IGV. */
    base: amount("base"),
    taxableBase: amount("taxable_base"),
    /** In a draft, the one typed from the document. */
    igv: amount("igv"),
    total: amount("total"),
    /** User ids in TicketYa. */
    createdBy: text("created_by").notNull(),
    registeredAt: instant("registered_at"),
    registeredBy: text("registered_by"),
    voidedAt: instant("voided_at"),
    voidedBy: text("voided_by"),
    voidReason: text("void_reason"),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("purchase_tenant_id_key").on(t.tenantId, t.id),
    // Drafts count, so whoever types it again finds out at once. A void one does not: it is typed again.
    uniqueIndex("purchase_document_idx")
      .on(t.tenantId, t.supplierId, t.documentType, sql`coalesce(${t.series}, '')`, t.number)
      .where(sql`${t.deletedAt} is null and ${t.status} <> 'void'`),
    index("purchase_date_idx").on(t.tenantId, t.issueDate, t.id),
    foreignKey({
      name: "purchase_branch_fk",
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branch.tenantId, branch.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "purchase_warehouse_fk",
      columns: [t.tenantId, t.warehouseId],
      foreignColumns: [warehouse.tenantId, warehouse.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "purchase_supplier_fk",
      columns: [t.tenantId, t.supplierId],
      foreignColumns: [party.tenantId, party.id],
    }).onDelete("restrict"),
    check(
      "purchase_status_check",
      sql`case ${t.status} when 'draft' then ${t.registeredAt} is null
        else ${t.status} in ('registered', 'void') and ${t.deletedAt} is null
          and num_nulls(${t.supplierId}, ${t.number}, ${t.issueDate}, ${t.receivedDate}, ${t.igvRate}, ${t.base},
            ${t.taxableBase}, ${t.igv}, ${t.total}, ${t.registeredAt}, ${t.registeredBy}) = 0
          and (${t.currency} = 'USD') = (${t.exchangeRate} is not null) end`,
    ),
    check(
      "purchase_void_check",
      sql`num_nulls(${t.voidedAt}, ${t.voidedBy}, ${t.voidReason}) = case ${t.status} when 'void' then 0 else 3 end`,
    ),
    check("purchase_document_type_check", sql`${t.documentType} in ('factura', 'boleta', 'other')`),
    check("purchase_currency_check", sql`${t.currency} in ('PEN', 'USD') and ${t.exchangeRate} > 0`),
    check("purchase_term_check", sql`${t.paymentTermDays} >= 0`),
    check(
      "purchase_amounts_check",
      sql`${t.discount} >= 0 and ${t.taxableBase} between 0 and ${t.base} and ${t.igv} >= 0 and ${t.total} = ${t.base} + ${t.igv}`,
    ),
  ],
);

/** Saving a draft again soft-deletes its lines and writes new ones. */
export const purchaseLine = pgTable(
  "purchase_line",
  {
    id: id(),
    tenantId: tenantId(),
    purchaseId: uuid("purchase_id").notNull(),
    /** 1, 2, 3… as in the document. */
    position: integer("position").notNull(),
    productId: uuid("product_id").notNull(),
    /** Copies: both may be renamed later. */
    productName: text("product_name").notNull(),
    unitName: text("unit_name").notNull(),
    /** Null in a draft when nobody chose it: registering decides. */
    igvType: text("igv_type", { enum: ["taxed", "exempt", "unaffected"] }),
    quantity: quantity("quantity").notNull(),
    /** As in the document: in its currency, without IGV and before its discount. Null only in a draft. */
    unitCost: unitPrice("unit_cost"),
    /** What it really cost, after the discount of the document. Set when it is registered. */
    netCostPen: unitPrice("net_cost_pen"),
    /** Only when it was bought in dollars. */
    netCostUsd: unitPrice("net_cost_usd"),
    ...timestamps,
    ...softDelete,
  },
  (t) => [
    unique("purchase_line_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("purchase_line_position_idx")
      .on(t.tenantId, t.purchaseId, t.position)
      .where(sql`${t.deletedAt} is null`),
    index("purchase_line_product_idx").on(t.tenantId, t.productId),
    foreignKey({
      name: "purchase_line_purchase_fk",
      columns: [t.tenantId, t.purchaseId],
      foreignColumns: [purchase.tenantId, purchase.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "purchase_line_product_fk",
      columns: [t.tenantId, t.productId],
      foreignColumns: [product.tenantId, product.id],
    }).onDelete("restrict"),
    check("purchase_line_igv_type_check", sql`${t.igvType} in ('taxed', 'exempt', 'unaffected')`),
    check("purchase_line_quantity_check", sql`${t.position} > 0 and ${t.quantity} > 0`),
    check("purchase_line_cost_check", sql`${t.unitCost} >= 0 and ${t.netCostPen} >= 0 and ${t.netCostUsd} >= 0`),
  ],
);
