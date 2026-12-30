import { schema } from "@ticketya/erp-db";
import { toLimaDateString } from "@ticketya/shared";
import { eq, inArray, sql } from "drizzle-orm";
import type { AttentionDocument, AttentionReason } from "../schemas/sunat-attention";

const { salesDocument, UNRESOLVED_STATUSES } = schema;

/** Days after the issue date to send each type and its credit notes: R1 and R2 in docs/erp/einvoicing.md. */
const DAYS_TO_SEND = { factura: 3, boleta: 5 };
/** The retries of the first hour are normal. */
const NORMAL_WAIT_MS = 60 * 60_000;

/** Those that somebody may have to know about. */
export const WATCHED_STATUSES = [
  ...UNRESOLVED_STATUSES,
  "rejected",
] as const satisfies readonly AttentionDocument["status"][];

/** Nothing more happens to them by itself. */
export const STOPPED_STATUSES = ["rejected", "needs_fix", "conflict"] as const;

/** Last Lima day on which SUNAT takes a sales document. */
export const lastDay = sql<string>`(${salesDocument.issueDate} + case ${salesDocument.type}
  when 'factura' then ${sql.raw(String(DAYS_TO_SEND.factura))}
  when 'factura_credit_note' then ${sql.raw(String(DAYS_TO_SEND.factura))} else ${sql.raw(String(DAYS_TO_SEND.boleta))} end)`;

/** Why a watched document needs attention: the first that matches. Null when it does not. */
export function attentionReason(now: Date) {
  const today = sql`${toLimaDateString(now)}::date`;
  const issuedBefore = new Date(now.getTime() - NORMAL_WAIT_MS);
  // A rejected one is no longer waiting for its deadline.
  return sql<AttentionReason | null>`case
    when ${eq(salesDocument.status, "rejected")} then 'stopped'
    when ${lastDay} < ${today} then 'late'
    when ${lastDay} <= ${today} + 1 then 'due_soon'
    when ${inArray(salesDocument.status, [...STOPPED_STATUSES])} then 'stopped'
    when ${salesDocument.issuedAt} < ${issuedBefore.toISOString()}::timestamptz then 'delayed'
  end`;
}
