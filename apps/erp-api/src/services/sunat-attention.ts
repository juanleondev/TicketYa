import { type Database, schema } from "@ticketya/erp-db";
import { and, asc, desc, eq, exists, gte, inArray, isNotNull, lte, sql } from "drizzle-orm";
import type { Issue } from "../einvoicing/provider";
import type { BranchAccess } from "../lib/branch-access";
import {
  ATTENTION_REASONS,
  type AttentionDocument,
  type AttentionReason,
  type SunatAttentionQuery,
  type SunatAttentionResponse,
  type SunatDaysQuery,
  type SunatDaysResponse,
} from "../schemas/sunat-attention";
import type { Bindings } from "../types";
import { attentionReason, lastDay, WATCHED_STATUSES } from "./sunat-deadlines";
import { sendingState } from "./sunat-sending";

const { registerSale, salesDocument, sunatAnswer, sunatAttempt, UNRESOLVED_STATUSES } = schema;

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
  const [sending, counted, rows] = await Promise.all([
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
  ]);
  const of = (name: AttentionReason) => counted.find((row) => row.reason === name)?.documents ?? 0;
  const counts = Object.fromEntries(ATTENTION_REASONS.map((name) => [name, of(name)])) as Record<
    AttentionReason,
    number
  >;
  const ids = rows.map(({ id }) => id);
  const [issues, registered] = await Promise.all([lastIssues(db, tenantId, ids), findRegistered(db, tenantId, ids)]);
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
async function lastIssues(db: Database, tenantId: string, ids: string[]): Promise<Map<string, Issue[]>> {
  if (ids.length === 0) return new Map();
  const issues = sql<Issue[]>`${sunatAnswer.detail}->'issues'`;
  const rows = await db
    .selectDistinctOn([sunatAttempt.documentId], { documentId: sunatAttempt.documentId, issues })
    .from(sunatAttempt)
    .innerJoin(
      sunatAnswer,
      and(eq(sunatAnswer.tenantId, sunatAttempt.tenantId), eq(sunatAnswer.attemptId, sunatAttempt.id)),
    )
    .where(
      and(
        eq(sunatAttempt.tenantId, tenantId),
        inArray(sunatAttempt.documentId, ids),
        sql`jsonb_array_length(${issues}) > 0`,
      ),
    )
    .orderBy(sunatAttempt.documentId, desc(sunatAttempt.id));
  return new Map(rows.flatMap(({ documentId, issues }) => (documentId ? [[documentId, issues]] : [])));
}
