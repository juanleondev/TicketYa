import { type Database, schema } from "@ticketya/erp-db";
import { toLimaDateString } from "@ticketya/shared";
import { and, asc, desc, eq, exists, gte, inArray, isNotNull, lt, lte, notExists, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { lastGuideDay } from "../einvoicing/guiding";
import type { Issue } from "../einvoicing/provider";
import { VOID_DAYS } from "../einvoicing/voiding";
import type { BranchAccess } from "../lib/branch-access";
import {
  ATTENTION_REASONS,
  type AttentionDocument,
  type AttentionGuide,
  type AttentionReason,
  type AttentionVoid,
  type SunatAttentionQuery,
  type SunatAttentionResponse,
  type SunatDaysQuery,
  type SunatDaysResponse,
} from "../schemas/sunat-attention";
import type { Bindings } from "../types";
import { attentionReason, lastDay, NORMAL_WAIT_MS, WATCHED_STATUSES } from "./sunat-deadlines";
import { guideSendingState, sendingState } from "./sunat-sending";

const {
  auditLog,
  despatchGuide,
  registerSale,
  salesDocument,
  salesVoid,
  stockMovement,
  sunatAnswer,
  sunatAttempt,
  UNRESOLVED_STATUSES,
} = schema;

const DAY_MS = 24 * 60 * 60_000;
/** One that failed is news for this long: its document is valid, and nobody may want to do anything about it. */
const FAILED_VOID_DAYS = 7;
const MAX_VOIDS = 50;
/** The same for a guide that will not be accepted, unless it took goods out: those are missing until it is closed. */
const FAILED_GUIDE_DAYS = 7;
/** Shorter than for documents, because the goods are waiting. SUNAT usually answers in seconds. */
const GUIDE_WAIT_MS = 5 * 60_000;
const MAX_GUIDES = 50;

/**
 * Sales documents that SUNAT has not accepted and somebody has to know about, most urgent first.
 * It only reads: the sending is who changes their status.
 */
export async function listSunatAttention(
  db: Database,
  env: Bindings,
  tenantId: string,
  branches: BranchAccess,
  { page, pageSize, branchId }: SunatAttentionQuery,
  now = new Date(),
): Promise<SunatAttentionResponse> {
  const watched = db.$with("watched").as(
    db
      .select({
        id: salesDocument.id,
        branchId: salesDocument.branchId,
        type: salesDocument.type,
        series: salesDocument.series,
        number: salesDocument.number,
        customerId: salesDocument.customerId,
        customerName: salesDocument.customerName,
        currency: salesDocument.currency,
        total: salesDocument.total,
        issueDate: salesDocument.issueDate,
        lastDay: sql<string>`${lastDay}::text`.as("last_day"),
        status: salesDocument.status,
        reason: attentionReason(now).as("reason"),
        fromRegister: sql<boolean>`${exists(
          db
            .select({ id: registerSale.id })
            .from(registerSale)
            .where(and(eq(registerSale.tenantId, tenantId), eq(registerSale.documentId, salesDocument.id))),
        )}`.as("from_register"),
      })
      .from(salesDocument)
      .where(
        and(
          eq(salesDocument.tenantId, tenantId),
          branches.where(salesDocument.branchId, branchId),
          inArray(salesDocument.status, [...WATCHED_STATUSES]),
        ),
      ),
  );
  const urgency = sql`array_position(array[${sql.raw(ATTENTION_REASONS.map((name) => `'${name}'`).join(", "))}], ${watched.reason})`;
  const [sending, counted, rows, voids, guides] = await Promise.all([
    sendingState(db, env, tenantId),
    db
      .with(watched)
      .select({ reason: watched.reason, documents: sql<number>`count(*)::int` })
      .from(watched)
      .where(isNotNull(watched.reason))
      .groupBy(watched.reason),
    db
      .with(watched)
      .select()
      .from(watched)
      .where(isNotNull(watched.reason))
      .orderBy(urgency, asc(watched.lastDay), asc(watched.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    listVoids(db, tenantId, branches, branchId, now),
    listGuides(db, env, tenantId, branches, branchId, now),
  ]);
  const of = (name: AttentionReason) => counted.find((row) => row.reason === name)?.documents ?? 0;
  const counts = Object.fromEntries(ATTENTION_REASONS.map((name) => [name, of(name)])) as Record<
    AttentionReason,
    number
  >;
  const ids = rows.map(({ id }) => id);
  const [issues, registered] = await Promise.all([
    lastIssues(db, tenantId, "documentId", ids),
    findRegistered(db, tenantId, ids),
  ]);
  return {
    page,
    pageSize,
    total: counted.reduce((total, { documents }) => total + documents, 0),
    sending,
    counts,
    documents: rows.map((row) => ({
      ...row,
      registered: registered.has(row.id),
      issues: issues.get(row.id) ?? [],
    })) as AttentionDocument[],
    ...voids,
    guides,
  };
}

/** The last void of each document, when SUNAT did not void it or has not answered for a day. */
async function listVoids(
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  branchId: string | undefined,
  now: Date,
): Promise<{ voidTotal: number; voids: AttentionVoid[] }> {
  const newer = alias(salesVoid, "newer");
  const note = alias(salesDocument, "note");
  const failed = and(
    inArray(salesVoid.status, [...schema.FAILED_VOID_STATUSES]),
    gte(salesVoid.updatedAt, new Date(now.getTime() - FAILED_VOID_DAYS * DAY_MS)),
    // Whoever closed it by hand already knows.
    notExists(
      db
        .select({ id: auditLog.id })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.tenantId, tenantId),
            eq(auditLog.entity, "sales_void"),
            eq(auditLog.entityId, sql`${salesVoid.id}::text`),
            eq(auditLog.action, "sales_void.closed"),
          ),
        ),
    ),
    // It was solved with a credit note.
    notExists(
      db
        .select({ id: note.id })
        .from(note)
        .where(
          and(
            eq(note.tenantId, tenantId),
            eq(note.affectedId, salesDocument.id),
            inArray(note.status, [...UNRESOLVED_STATUSES, "accepted"]),
          ),
        ),
    ),
  );
  const silent = and(
    inArray(salesVoid.status, ["pending", "sending", "processing", "unknown"]),
    or(
      lt(salesVoid.createdAt, new Date(now.getTime() - DAY_MS)),
      // Today or tomorrow is the last day: there is still time to do something.
      and(
        lt(salesVoid.createdAt, new Date(now.getTime() - NORMAL_WAIT_MS)),
        sql`${salesDocument.issueDate} + ${sql.raw(String(VOID_DAYS))} <= ${toLimaDateString(now)}::date + 1`,
      ),
    ),
  );
  const rows = await db
    .select({
      id: salesVoid.id,
      documentId: salesDocument.id,
      branchId: salesDocument.branchId,
      type: salesDocument.type,
      series: salesDocument.series,
      number: salesDocument.number,
      customerName: salesDocument.customerName,
      issueDate: salesDocument.issueDate,
      lastDay: sql<string>`(${salesDocument.issueDate} + ${sql.raw(String(VOID_DAYS))})::text`,
      status: salesVoid.status,
      total: sql<number>`(count(*) over ())::int`,
    })
    .from(salesVoid)
    .innerJoin(
      salesDocument,
      and(eq(salesDocument.tenantId, salesVoid.tenantId), eq(salesDocument.id, salesVoid.documentId)),
    )
    .where(
      and(
        eq(salesVoid.tenantId, tenantId),
        branches.where(salesDocument.branchId, branchId),
        or(eq(salesVoid.status, "needs_fix"), silent, failed),
        notExists(
          db
            .select({ id: newer.id })
            .from(newer)
            .where(
              and(
                eq(newer.tenantId, tenantId),
                eq(newer.documentId, salesVoid.documentId),
                sql`${newer.id} > ${salesVoid.id}`,
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(salesDocument.issueDate), asc(salesVoid.id))
    .limit(MAX_VOIDS);
  const issues = await lastIssues(
    db,
    tenantId,
    "voidId",
    rows.map(({ id }) => id),
  );
  return {
    voidTotal: rows[0]?.total ?? 0,
    voids: rows.map(({ id, total: _total, ...row }) => ({ ...row, issues: issues.get(id) ?? [] }) as AttentionVoid),
  };
}

/** Those that nobody should wait for any more, and those that SUNAT takes too long to answer. */
async function listGuides(
  db: Database,
  env: Bindings,
  tenantId: string,
  branches: BranchAccess,
  branchId: string | undefined,
  now: Date,
): Promise<SunatAttentionResponse["guides"]> {
  const stopped = and(
    inArray(despatchGuide.status, ["needs_fix", "conflict", "rejected", "expired"]),
    or(gte(despatchGuide.updatedAt, new Date(now.getTime() - FAILED_GUIDE_DAYS * DAY_MS)), despatchGuide.movesStock),
    // One closed as expired already gave its goods back.
    notExists(
      db
        .select({ id: stockMovement.id })
        .from(stockMovement)
        .where(
          and(
            eq(stockMovement.tenantId, tenantId),
            eq(stockMovement.sourceType, "despatch_guide"),
            eq(stockMovement.sourceId, sql`${despatchGuide.id}::text`),
            isNotNull(stockMovement.reversesId),
          ),
        ),
    ),
  );
  const silent = and(
    inArray(despatchGuide.status, ["pending", "sending", "processing", "unknown"]),
    lt(despatchGuide.issuedAt, new Date(now.getTime() - GUIDE_WAIT_MS)),
  );
  const [sending, rows] = await Promise.all([
    guideSendingState(db, env, tenantId),
    db
      .select({
        id: despatchGuide.id,
        branchId: despatchGuide.branchId,
        series: despatchGuide.series,
        number: despatchGuide.number,
        recipientName: despatchGuide.recipientName,
        issueDate: despatchGuide.issueDate,
        movesStock: despatchGuide.movesStock,
        status: despatchGuide.status,
        total: sql<number>`(count(*) over ())::int`,
      })
      .from(despatchGuide)
      .where(
        and(
          eq(despatchGuide.tenantId, tenantId),
          branches.where(despatchGuide.branchId, branchId),
          or(stopped, silent),
        ),
      )
      .orderBy(desc(despatchGuide.issuedAt), desc(despatchGuide.id))
      .limit(MAX_GUIDES),
  ]);
  const issues = await lastIssues(
    db,
    tenantId,
    "guideId",
    rows.map(({ id }) => id),
  );
  return {
    sending,
    total: rows[0]?.total ?? 0,
    first: rows.map(
      ({ total: _total, ...row }) =>
        ({ ...row, lastDay: lastGuideDay(row.issueDate), issues: issues.get(row.id) ?? [] }) as AttentionGuide,
    ),
  };
}

/** How many documents of each day SUNAT accepted, and what happened to the others. */
export async function listSunatDays(
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  { page, pageSize, branchId, from, to }: SunatDaysQuery,
): Promise<SunatDaysResponse> {
  const { status, issueDate } = salesDocument;
  const mine = and(
    eq(salesDocument.tenantId, tenantId),
    branches.where(salesDocument.branchId, branchId),
    from ? gte(issueDate, from) : undefined,
    to ? lte(issueDate, to) : undefined,
  );
  const count = (statuses: readonly (typeof salesDocument.$inferSelect)["status"][]) =>
    sql<number>`(count(*) filter (where ${inArray(status, [...statuses])}))::int`;
  const [[counted], days] = await Promise.all([
    db
      .select({ total: sql<number>`count(distinct ${issueDate})::int` })
      .from(salesDocument)
      .where(mine),
    db
      .select({
        day: issueDate,
        issued: sql<number>`count(*)::int`,
        accepted: count(["accepted", "voided"]),
        rejected: count(["rejected"]),
        closed: count(["expired", "cancelled", "superseded"]),
        open: count(UNRESOLVED_STATUSES),
      })
      .from(salesDocument)
      .where(mine)
      .groupBy(issueDate)
      .orderBy(desc(issueDate))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
  ]);
  return { page, pageSize, total: counted?.total ?? 0, days };
}

/** Those whose last send SUNAT answered with `already_registered`. */
async function findRegistered(db: Database, tenantId: string, ids: string[]): Promise<Set<string | null>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .selectDistinctOn([sunatAttempt.documentId], {
      documentId: sunatAttempt.documentId,
      outcome: sunatAnswer.outcome,
    })
    .from(sunatAttempt)
    .leftJoin(
      sunatAnswer,
      and(eq(sunatAnswer.tenantId, sunatAttempt.tenantId), eq(sunatAnswer.attemptId, sunatAttempt.id)),
    )
    .where(
      and(eq(sunatAttempt.tenantId, tenantId), inArray(sunatAttempt.documentId, ids), eq(sunatAttempt.kind, "send")),
    )
    .orderBy(sunatAttempt.documentId, desc(sunatAttempt.id));
  return new Set(rows.flatMap(({ documentId, outcome }) => (outcome === "already_registered" ? [documentId] : [])));
}

/** Of the last answer that has any: a lookup that finds another document under the number says nothing. */
async function lastIssues(
  db: Database,
  tenantId: string,
  owner: "documentId" | "voidId" | "guideId",
  ids: string[],
): Promise<Map<string, Issue[]>> {
  if (ids.length === 0) return new Map();
  const ownerId = sunatAttempt[owner];
  const issues = sql<Issue[]>`${sunatAnswer.detail}->'issues'`;
  const rows = await db
    .selectDistinctOn([ownerId], { id: ownerId, issues })
    .from(sunatAttempt)
    .innerJoin(
      sunatAnswer,
      and(eq(sunatAnswer.tenantId, sunatAttempt.tenantId), eq(sunatAnswer.attemptId, sunatAttempt.id)),
    )
    .where(and(eq(sunatAttempt.tenantId, tenantId), inArray(ownerId, ids), sql`jsonb_array_length(${issues}) > 0`))
    .orderBy(ownerId, desc(sunatAttempt.id));
  return new Map(rows.flatMap(({ id, issues }) => (id ? [[id, issues]] : [])));
}
