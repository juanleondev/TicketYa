import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { id, instant, timestamps } from "./columns";
import { salesDocument } from "./sales-document";
import { tenantId } from "./tenant";

/** Where a void is with SUNAT: "A void is its own record" in docs/erp/einvoicing.md. */
export const SALES_VOID_STATUSES = [
  "pending",
  "sending",
  "processing",
  "unknown",
  "needs_fix",
  /** SUNAT voided the document. */
  "done",
  /** SUNAT says that the document cannot be voided. It stays valid. */
  "refused",
  /** The days to void it ran out before SUNAT had the notice, or its owner gave up. It stays valid. */
  "late",
] as const;
export type SalesVoidStatus = (typeof SALES_VOID_STATUSES)[number];
/** Those after which the document is valid and can be credited or voided again. */
export const FAILED_VOID_STATUSES = ["refused", "late"] as const satisfies readonly SalesVoidStatus[];

/** Asking SUNAT to void a factura or a boleta. The document stays valid until this is `done`. */
export const salesVoid = pgTable(
  "sales_void",
  {
    id: id(),
    tenantId: tenantId(),
    documentId: uuid("document_id").notNull(),
    reason: text("reason").notNull(),
    /** Whether the goods left and came back. If not, who counted them since then had them on the shelf. */
    goodsLeft: boolean("goods_left").notNull(),
    /** User id in TicketYa. */
    requestedBy: text("requested_by").notNull(),
    status: text("status", { enum: SALES_VOID_STATUSES }).notNull().default("pending"),
    /** The same as in `sales_document`. */
    sendNextAt: instant("send_next_at").defaultNow(),
    sendTries: integer("send_tries").notNull().default(0),
    ...timestamps,
  },
  (t) => [
    unique("sales_void_tenant_id_key").on(t.tenantId, t.id),
    index("sales_void_document_idx").on(t.tenantId, t.documentId),
    // One at a time.
    uniqueIndex("sales_void_current_idx")
      .on(t.tenantId, t.documentId)
      .where(sql`${t.status} not in ('refused', 'late')`),
    index("sales_void_send_idx").on(t.sendNextAt).where(sql`${t.sendNextAt} is not null`),
    foreignKey({
      name: "sales_void_document_fk",
      columns: [t.tenantId, t.documentId],
      foreignColumns: [salesDocument.tenantId, salesDocument.id],
    }).onDelete("restrict"),
    check(
      "sales_void_status_check",
      sql`${t.status} in ('pending', 'sending', 'processing', 'unknown', 'needs_fix', 'done', 'refused', 'late')`,
    ),
  ],
);

/**
 * Last number of the void notices of a business, by kind and day: SUNAT wants each one numbered once, whatever the
 * series of the documents.
 */
export const sunatNoticeCount = pgTable(
  "sunat_notice_count",
  {
    id: id(),
    tenantId: tenantId(),
    kind: text("kind", { enum: ["factura", "boleta"] }).notNull(),
    /** In Lima. */
    day: date("day").notNull(),
    last: integer("last").notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("sunat_notice_count_day_idx").on(t.tenantId, t.kind, t.day),
    check("sunat_notice_count_check", sql`${t.kind} in ('factura', 'boleta') and ${t.last} between 1 and 99999`),
  ],
);
