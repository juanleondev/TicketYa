import { type Database, schema } from "@ticketya/erp-db";
import { toLimaDateString } from "@ticketya/shared";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { BranchAccess } from "../lib/branch-access";
import {
  ATTENTION_REASONS,
  type AttentionDocument,
  type AttentionReason,
  type SunatAttentionQuery,
  type SunatAttentionResponse,
} from "../schemas/sunat-attention";

const { salesDocument, UNRESOLVED_STATUSES } = schema;

/** Days after the issue date to send each type by itself: R1 and R2 in docs/erp/einvoicing.md. */
const DAYS_TO_SEND = { factura: 3, boleta: 5 };
/** The retries of the first hour are normal. */
const NORMAL_WAIT_MS = 60 * 60_000;

const STOPPED = ["rejected", "needs_fix", "conflict"] as const;
const WATCHED = [
  ...UNRESOLVED_STATUSES,
  "rejected",
  "expired",
] as const satisfies readonly AttentionDocument["status"][];

const lastDay = sql<string>`(${salesDocument.issueDate} + case ${salesDocument.type}
  when 'factura' then ${sql.raw(String(DAYS_TO_SEND.factura))} else ${sql.raw(String(DAYS_TO_SEND.boleta))} end)`;

/**
 * Sales documents that SUNAT has not accepted and somebody has to know about, most urgent first.
 * It only reads: the sending is who changes their status.
 */
export async function listSunatAttention(
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  { page, pageSize, branchId }: SunatAttentionQuery,
  now = new Date(),
): Promise<SunatAttentionResponse> {
  const today = sql`${toLimaDateString(now)}::date`;
  const issuedBefore = new Date(now.getTime() - NORMAL_WAIT_MS);
  // The first that matches. A rejected one is no longer waiting for its deadline.
  const reason = sql<AttentionReason | null>`case
    when ${eq(salesDocument.status, "rejected")} then 'stopped'
    when ${eq(salesDocument.status, "expired")} or ${lastDay} < ${today} then 'late'
    when ${lastDay} <= ${today} + 1 then 'due_soon'
    when ${inArray(salesDocument.status, [...STOPPED])} then 'stopped'
    when ${salesDocument.issuedAt} < ${issuedBefore.toISOString()}::timestamptz then 'delayed'
  end`;
  const watched = db.$with("watched").as(
    db
      .select({
        id: salesDocument.id,
        branchId: salesDocument.branchId,
        type: salesDocument.type,
        series: salesDocument.series,
        number: salesDocument.number,
        customerName: salesDocument.customerName,
        currency: salesDocument.currency,
        total: salesDocument.total,
        issueDate: salesDocument.issueDate,
        lastDay: lastDay.as("last_day"),
        status: salesDocument.status,
        reason: reason.as("reason"),
      })
      .from(salesDocument)
      .where(
        and(
          eq(salesDocument.tenantId, tenantId),
          branches.where(salesDocument.branchId, branchId),
          inArray(salesDocument.status, [...WATCHED]),
        ),
      ),
  );
  const urgency = sql`array_position(array[${sql.raw(ATTENTION_REASONS.map((name) => `'${name}'`).join(", "))}], ${watched.reason})`;
  const [counted, rows] = await Promise.all([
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
  return {
    page,
    pageSize,
    total: counted.reduce((total, { documents }) => total + documents, 0),
    counts,
    documents: rows as AttentionDocument[],
  };
}
