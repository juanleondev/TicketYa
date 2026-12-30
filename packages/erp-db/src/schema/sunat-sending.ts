import { sql } from "drizzle-orm";
import { check, foreignKey, index, jsonb, pgTable, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { bytea, id, instant, timestamps } from "./columns";
import { despatchGuide } from "./despatch-guide";
import { salesDocument } from "./sales-document";
import { salesVoid } from "./sales-void";
import { sunatAccount } from "./sunat-account";
import { tenantId } from "./tenant";

/** Signed files, a ledger: a document has another one only if it had to be corrected or signed again. */
export const sunatFile = pgTable(
  "sunat_file",
  {
    id: id(),
    tenantId: tenantId(),
    /** What it is about: one of the three. */
    documentId: uuid("document_id"),
    voidId: uuid("void_id"),
    guideId: uuid("guide_id"),
    /** Whose certificate signed it. Null: the fake, which has none. */
    accountId: uuid("account_id"),
    /** As SUNAT names it, without extension. */
    fileName: text("file_name").notNull(),
    xml: text("xml").notNull(),
    /** Digest of the signature. */
    hash: text("hash").notNull(),
    ...timestamps,
  },
  (t) => [
    unique("sunat_file_tenant_id_key").on(t.tenantId, t.id),
    index("sunat_file_document_idx").on(t.tenantId, t.documentId, t.id),
    index("sunat_file_void_idx").on(t.tenantId, t.voidId, t.id).where(sql`${t.voidId} is not null`),
    index("sunat_file_guide_idx").on(t.tenantId, t.guideId, t.id).where(sql`${t.guideId} is not null`),
    foreignKey({
      name: "sunat_file_guide_fk",
      columns: [t.tenantId, t.guideId],
      foreignColumns: [despatchGuide.tenantId, despatchGuide.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "sunat_file_document_fk",
      columns: [t.tenantId, t.documentId],
      foreignColumns: [salesDocument.tenantId, salesDocument.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "sunat_file_void_fk",
      columns: [t.tenantId, t.voidId],
      foreignColumns: [salesVoid.tenantId, salesVoid.id],
    }).onDelete("restrict"),
    check("sunat_file_owner_check", sql`num_nonnulls(${t.documentId}, ${t.voidId}, ${t.guideId}) = 1`),
    foreignKey({
      name: "sunat_file_account_fk",
      columns: [t.tenantId, t.accountId],
      foreignColumns: [sunatAccount.tenantId, sunatAccount.id],
    }).onDelete("restrict"),
  ],
);

/** Every call to SUNAT, saved before making it: one without an answer means that we do not know. A ledger. */
export const sunatAttempt = pgTable(
  "sunat_attempt",
  {
    id: id(),
    tenantId: tenantId(),
    /** What it is about: one of the three. */
    documentId: uuid("document_id"),
    voidId: uuid("void_id"),
    guideId: uuid("guide_id"),
    kind: text("kind", { enum: ["send", "lookup"] }).notNull(),
    /**
     * What was sent. Null when the file could not even be made, and nothing left; or in one without an answer that was
     * saved after restoring a backup, and which SUNAT may have.
     */
    fileId: uuid("file_id"),
    ...timestamps,
  },
  (t) => [
    unique("sunat_attempt_tenant_id_key").on(t.tenantId, t.id),
    index("sunat_attempt_document_idx").on(t.tenantId, t.documentId, t.id),
    index("sunat_attempt_void_idx").on(t.tenantId, t.voidId, t.id).where(sql`${t.voidId} is not null`),
    index("sunat_attempt_guide_idx").on(t.tenantId, t.guideId, t.id).where(sql`${t.guideId} is not null`),
    foreignKey({
      name: "sunat_attempt_guide_fk",
      columns: [t.tenantId, t.guideId],
      foreignColumns: [despatchGuide.tenantId, despatchGuide.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "sunat_attempt_document_fk",
      columns: [t.tenantId, t.documentId],
      foreignColumns: [salesDocument.tenantId, salesDocument.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "sunat_attempt_void_fk",
      columns: [t.tenantId, t.voidId],
      foreignColumns: [salesVoid.tenantId, salesVoid.id],
    }).onDelete("restrict"),
    check("sunat_attempt_owner_check", sql`num_nonnulls(${t.documentId}, ${t.voidId}, ${t.guideId}) = 1`),
    foreignKey({
      name: "sunat_attempt_file_fk",
      columns: [t.tenantId, t.fileId],
      foreignColumns: [sunatFile.tenantId, sunatFile.id],
    }).onDelete("restrict"),
    check("sunat_attempt_kind_check", sql`${t.kind} in ('send', 'lookup')`),
  ],
);

/** What came back from an attempt, a ledger. */
export const sunatAnswer = pgTable(
  "sunat_answer",
  {
    id: id(),
    tenantId: tenantId(),
    attemptId: uuid("attempt_id").notNull(),
    /** `kind` of the outcome in `einvoicing/provider.ts`. */
    outcome: text("outcome").notNull(),
    /** The whole outcome but the receipt. */
    detail: jsonb("detail").notNull(),
    /** SUNAT's signed answer (CDR), the zip as it came. */
    receiptName: text("receipt_name"),
    receipt: bytea("receipt"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("sunat_answer_attempt_idx").on(t.tenantId, t.attemptId),
    foreignKey({
      name: "sunat_answer_attempt_fk",
      columns: [t.tenantId, t.attemptId],
      foreignColumns: [sunatAttempt.tenantId, sunatAttempt.id],
    }).onDelete("restrict"),
    check("sunat_answer_receipt_check", sql`(${t.receipt} is null) = (${t.receiptName} is null)`),
  ],
);

/**
 * The sending of a business stopped, because its login or its certificate fails for every document. Guides have a
 * login of their own, and stop apart.
 */
export const sunatPause = pgTable(
  "sunat_pause",
  {
    id: id(),
    tenantId: tenantId(),
    /** The one that found out: a guide pauses the guides, and a document the rest. */
    documentId: uuid("document_id"),
    guideId: uuid("guide_id"),
    /** What SUNAT said: `[{ code, message }]`. */
    issues: jsonb("issues").$type<{ code: string; message: string }[]>().notNull(),
    /** Null while it is paused. */
    resumedAt: instant("resumed_at"),
    /** User id in TicketYa. */
    resumedBy: text("resumed_by"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("sunat_pause_current_idx")
      .on(t.tenantId)
      .where(sql`${t.resumedAt} is null and ${t.documentId} is not null`),
    uniqueIndex("sunat_pause_current_guides_idx")
      .on(t.tenantId)
      .where(sql`${t.resumedAt} is null and ${t.guideId} is not null`),
    foreignKey({
      name: "sunat_pause_guide_fk",
      columns: [t.tenantId, t.guideId],
      foreignColumns: [despatchGuide.tenantId, despatchGuide.id],
    }).onDelete("restrict"),
    check("sunat_pause_owner_check", sql`num_nonnulls(${t.documentId}, ${t.guideId}) = 1`),
    foreignKey({
      name: "sunat_pause_document_fk",
      columns: [t.tenantId, t.documentId],
      foreignColumns: [salesDocument.tenantId, salesDocument.id],
    }).onDelete("restrict"),
    check("sunat_pause_resumed_check", sql`(${t.resumedAt} is null) = (${t.resumedBy} is null)`),
  ],
);

/** A document that SUNAT has not accepted and somebody had to know about: once for each reason. A ledger. */
export const sunatAlert = pgTable(
  "sunat_alert",
  {
    id: id(),
    tenantId: tenantId(),
    documentId: uuid("document_id").notNull(),
    /** Delayed, about to expire or late; or the state it stopped in. */
    reason: text("reason", {
      enum: ["delayed", "due_soon", "late", "rejected", "needs_fix", "conflict"],
    }).notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("sunat_alert_once_idx").on(t.tenantId, t.documentId, t.reason),
    foreignKey({
      name: "sunat_alert_document_fk",
      columns: [t.tenantId, t.documentId],
      foreignColumns: [salesDocument.tenantId, salesDocument.id],
    }).onDelete("restrict"),
    check(
      "sunat_alert_reason_check",
      sql`${t.reason} in ('delayed', 'due_soon', 'late', 'rejected', 'needs_fix', 'conflict')`,
    ),
  ],
);

/** What the fake SUNAT of development, tests and previews remembers. Empty in staging and production. */
export const sunatFake = pgTable(
  "sunat_fake",
  {
    id: id(),
    tenantId: tenantId(),
    key: text("key").notNull(),
    value: text("value"),
    ...timestamps,
  },
  (t) => [uniqueIndex("sunat_fake_key_idx").on(t.tenantId, t.key)],
);
