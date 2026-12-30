import { sql } from "drizzle-orm";
import {
  boolean,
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
import { branch } from "./branch";
import { amount, exchangeRateValue, id, instant, quantity, timestamps, unitPrice } from "./columns";
import { documentSeries } from "./document-series";
import { party } from "./party";
import { product } from "./product";
import { tenantId } from "./tenant";

/** What happens to a document at SUNAT: "States of a document" in docs/erp/einvoicing.md. */
export const SALES_DOCUMENT_STATUSES = [
  "pending",
  "sending",
  "processing",
  "unknown",
  "needs_fix",
  "conflict",
  "accepted",
  "rejected",
  "expired",
  "cancelled",
  "superseded",
  "voided",
] as const;
export type SalesDocumentStatus = (typeof SALES_DOCUMENT_STATUSES)[number];

/** Those that still need something from the sending or from a person. */
export const UNRESOLVED_STATUSES = [
  "pending",
  "sending",
  "processing",
  "unknown",
  "needs_fix",
  "conflict",
] as const satisfies readonly SalesDocumentStatus[];

/** A credit note is numbered apart from what it credits: each has its own series. */
export const CREDIT_NOTE_TYPES = ["factura_credit_note", "boleta_credit_note"] as const;
export const SALES_DOCUMENT_TYPES = ["factura", "boleta", ...CREDIT_NOTE_TYPES] as const;

/**
 * A factura, a boleta or a credit note of one of them, with copies of everything it prints. It is never edited or deleted, only
 * voided or credited: a trigger refuses to change any of these columns except `status`. Columns
 * added later are not frozen unless their migration says so.
 */
export const salesDocument = pgTable(
  "sales_document",
  {
    id: id(),
    tenantId: tenantId(),
    branchId: uuid("branch_id").notNull(),
    type: text("type", { enum: SALES_DOCUMENT_TYPES }).notNull(),
    seriesId: uuid("series_id").notNull(),
    series: text("series").notNull(),
    number: integer("number").notNull(),
    issuedAt: instant("issued_at").notNull(),
    /** Day of `issuedAt` in Lima: SUNAT's deadlines count from it. */
    issueDate: date("issue_date").notNull(),
    /** When the sale was made, which may be days before: a register without internet. */
    soldAt: instant("sold_at").notNull(),
    /** User id in TicketYa of who issued it; null when the system did. */
    issuedBy: text("issued_by"),

    issuerRuc: text("issuer_ruc").notNull(),
    issuerName: text("issuer_name").notNull(),
    issuerAddress: text("issuer_address"),
    issuerUbigeo: text("issuer_ubigeo"),
    establishmentCode: text("establishment_code").notNull(),

    /** What a credit note credits, and why: SUNAT's catalog 09 and an explanation. Null in a sale. */
    affectedId: uuid("affected_id"),
    reasonCode: text("reason_code"),
    reason: text("reason"),

    /** Null in a boleta to someone who did not identify themselves. */
    customerId: uuid("customer_id"),
    customerDocType: text("customer_doc_type", { enum: ["ruc", "dni", "ce", "passport"] }),
    customerDocNumber: text("customer_doc_number"),
    customerName: text("customer_name"),
    customerAddress: text("customer_address"),

    currency: text("currency", { enum: ["PEN", "USD"] }).notNull(),
    /** Soles per dollar, the selling rate. Null in soles. */
    exchangeRate: exchangeRateValue("exchange_rate"),
    /** Of the issue date: `18.00` is 18%. */
    igvPercentage: numeric("igv_percentage", { precision: 4, scale: 2 }).notNull(),
    /** Without IGV, by treatment. */
    taxed: amount("taxed").notNull(),
    exempt: amount("exempt").notNull(),
    unaffected: amount("unaffected").notNull(),
    igv: amount("igv").notNull(),
    /** What the customer pays. */
    total: amount("total").notNull(),

    /** Its instalments, when it is on credit, are in `receivable_instalment`. */
    paymentCondition: text("payment_condition", { enum: ["cash", "credit"] })
      .notNull()
      .default("cash"),
    /** False when the goods left with something else, such as a despatch guide. In a credit note, whether they come back. */
    movesStock: boolean("moves_stock").notNull(),
    status: text("status", { enum: SALES_DOCUMENT_STATUSES }).notNull().default("pending"),
    /** When the sending looks at it next, or until when a worker holds it. Null once there is nothing left to do. */
    sendNextAt: instant("send_next_at").defaultNow(),
    /** Times in a row that it could not be settled: each one waits longer. */
    sendTries: integer("send_tries").notNull().default(0),
    ...timestamps,
  },
  (t) => [
    unique("sales_document_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("sales_document_number_idx").on(t.tenantId, t.series, t.number),
    index("sales_document_issued_idx").on(t.tenantId, t.issuedAt, t.id),
    index("sales_document_customer_idx").on(t.tenantId, t.customerId),
    index("sales_document_affected_idx").on(t.tenantId, t.affectedId).where(sql`${t.affectedId} is not null`),
    index("sales_document_send_idx").on(t.sendNextAt).where(sql`${t.sendNextAt} is not null`),
    // Rejected ones too: somebody has to know about them.
    index("sales_document_unresolved_idx")
      .on(t.tenantId, t.status, t.branchId)
      .where(
        sql`${t.status} in (${sql.join(
          [...UNRESOLVED_STATUSES, "rejected"].map((status) => sql.raw(`'${status}'`)),
          sql`, `,
        )})`,
      ),
    foreignKey({
      name: "sales_document_branch_fk",
      columns: [t.tenantId, t.branchId],
      foreignColumns: [branch.tenantId, branch.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "sales_document_series_fk",
      columns: [t.tenantId, t.seriesId],
      foreignColumns: [documentSeries.tenantId, documentSeries.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "sales_document_customer_fk",
      columns: [t.tenantId, t.customerId],
      foreignColumns: [party.tenantId, party.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "sales_document_affected_fk",
      columns: [t.tenantId, t.affectedId],
      foreignColumns: [t.tenantId, t.id],
    }).onDelete("restrict"),
    check(
      "sales_document_type_check",
      sql`left(${t.series}, 1) = case when ${t.type} in ('factura', 'factura_credit_note') then 'F'
        when ${t.type} in ('boleta', 'boleta_credit_note') then 'B' else '' end`,
    ),
    check(
      "sales_document_affected_check",
      sql`num_nulls(${t.affectedId}, ${t.reasonCode}, ${t.reason}) =
        case when ${t.type} in ('factura_credit_note', 'boleta_credit_note') then 0 else 3 end`,
    ),
    check("sales_document_number_check", sql`${t.number} between 1 and 99999999`),
    check(
      "sales_document_customer_check",
      sql`num_nulls(${t.customerId}, ${t.customerDocType}, ${t.customerDocNumber}, ${t.customerName}) in (0, 4)
        and (${t.type} in ('boleta', 'boleta_credit_note') or (${t.customerDocType} is not distinct from 'ruc' and ${t.customerDocNumber} ~ '^[0-9]{11}$'))`,
    ),
    check(
      "sales_document_currency_check",
      sql`${t.currency} in ('PEN', 'USD') and (${t.currency} = 'PEN') = (${t.exchangeRate} is null) and ${t.exchangeRate} > 0`,
    ),
    check(
      "sales_document_total_check",
      sql`least(${t.taxed}, ${t.exempt}, ${t.unaffected}, ${t.igv}) >= 0 and ${t.total} > 0
        and ${t.taxed} + ${t.exempt} + ${t.unaffected} + ${t.igv} = ${t.total}`,
    ),
    check(
      "sales_document_payment_check",
      sql`${t.paymentCondition} = 'cash' or (${t.paymentCondition} = 'credit' and ${t.customerId} is not null)`,
    ),
    check(
      "sales_document_status_check",
      sql`${t.status} in (${sql.join(
        SALES_DOCUMENT_STATUSES.map((status) => sql.raw(`'${status}'`)),
        sql`, `,
      )})`,
    ),
  ],
);

/** Lines of a document, a ledger: neither they nor their copies ever change. */
export const salesDocumentLine = pgTable(
  "sales_document_line",
  {
    id: id(),
    tenantId: tenantId(),
    documentId: uuid("document_id").notNull(),
    /** 1, 2, 3… as printed. It is also the `source_line` of its stock movement. */
    position: integer("position").notNull(),
    /** In a credit note, the line it credits. */
    affectedLineId: uuid("affected_line_id"),
    /** Null for free text, which moves no stock and somebody should review. */
    productId: uuid("product_id"),
    code: text("code"),
    sunatCode: text("sunat_code"),
    description: text("description").notNull(),
    unitName: text("unit_name").notNull(),
    unitSunatCode: text("unit_sunat_code").notNull(),
    igvType: text("igv_type", { enum: ["taxed", "exempt", "unaffected"] }).notNull(),
    quantity: quantity("quantity").notNull(),
    /** With IGV, as it was typed. */
    unitPrice: unitPrice("unit_price").notNull(),
    /** Without IGV. */
    unitValue: unitPrice("unit_value").notNull(),
    /** The whole line without IGV, its IGV, and both. */
    value: amount("value").notNull(),
    igv: amount("igv").notNull(),
    total: amount("total").notNull(),
    ...timestamps,
  },
  (t) => [
    unique("sales_document_line_tenant_id_key").on(t.tenantId, t.id),
    uniqueIndex("sales_document_line_position_idx").on(t.tenantId, t.documentId, t.position),
    index("sales_document_line_product_idx").on(t.tenantId, t.productId),
    foreignKey({
      name: "sales_document_line_document_fk",
      columns: [t.tenantId, t.documentId],
      foreignColumns: [salesDocument.tenantId, salesDocument.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "sales_document_line_affected_fk",
      columns: [t.tenantId, t.affectedLineId],
      foreignColumns: [t.tenantId, t.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "sales_document_line_product_fk",
      columns: [t.tenantId, t.productId],
      foreignColumns: [product.tenantId, product.id],
    }).onDelete("restrict"),
    check(
      "sales_document_line_igv_check",
      sql`${t.igvType} in ('taxed', 'exempt', 'unaffected') and (${t.igvType} = 'taxed') = (${t.igv} > 0)`,
    ),
    check(
      "sales_document_line_amount_check",
      sql`${t.position} > 0 and ${t.quantity} > 0 and ${t.unitPrice} > 0 and ${t.value} > 0 and ${t.value} + ${t.igv} = ${t.total}`,
    ),
  ],
);
