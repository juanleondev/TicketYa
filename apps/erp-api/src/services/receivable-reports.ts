import { type Database, schema, type Transaction } from "@ticketya/erp-db";
import { decimal, sum, toAmount } from "@ticketya/erp-db/decimal";
import { toLimaDateString } from "@ticketya/shared";
import { and, asc, between, eq, gt, inArray, isNull, lt, type SQL, sql } from "drizzle-orm";
import { unionAll } from "drizzle-orm/pg-core";
import type { BranchAccess } from "../lib/branch-access";
import { fail } from "../lib/errors";
import { inSnapshot } from "../lib/transaction";
import {
  type AgingQuery,
  type AgingResponse,
  MAX_STATEMENT_DAYS,
  type StatementQuery,
  type StatementResponse,
} from "../schemas/receivables";
import { CURRENCIES } from "../schemas/sales-documents";
import { isOwed, settled } from "./receivables";

const { collection, party, receivable, receivableCredit, receivableInstalment, receivablePayment, salesDocument } =
  schema;
type Account = StatementResponse["accounts"][number];
type Entry = Account["entries"][number];

const DAY = 86_400_000;
const DEFAULT_DAYS = 90;
const addDays = (day: string, days: number) => new Date(Date.parse(day) + days * DAY).toISOString().slice(0, 10);

function periodOf({ from, to }: Pick<StatementQuery, "from" | "to">) {
  const until = to ?? toLimaDateString(new Date());
  const since = from ?? addDays(until, 1 - DEFAULT_DAYS);
  if (since > until) fail(400, "La fecha inicial debe ser anterior a la final.");
  if (addDays(since, MAX_STATEMENT_DAYS) <= until) fail(400, "El periodo puede ser de un año como máximo.");
  return { from: since, to: until };
}

/** Everything that changed what a customer owes, with its sign. A new kind of change adds itself here. */
function movementsOf(tx: Transaction, tenantId: string, customerId: string, ofBranch: (column: BranchColumn) => Where) {
  const sales = tx
    .select({
      kind: sql<Entry["kind"]>`'sale'`.as("kind"),
      // In a day, what was sold goes before what was paid.
      rank: sql<number>`1`.as("rank"),
      id: sql<string>`${salesDocument.id}`.as("id"),
      // Not the day it was issued: a register without internet issues days after the sale, maybe already paid.
      date: sql<string>`(${salesDocument.soldAt} at time zone 'America/Lima')::date`.as("date"),
      currency: sql<Account["currency"]>`${receivable.currency}`.as("currency"),
      amount: sql<string>`${receivable.amount}`.as("amount"),
      dueDate: sql<string | null>`${receivable.dueDate}`.as("due_date"),
      instalments: sql<number | null>`(select count(*)::int from ${receivableInstalment} where
        ${receivableInstalment.tenantId} = ${receivable.tenantId}
        and ${receivableInstalment.receivableId} = ${receivable.id})`.as("instalments"),
      method: sql<Entry["method"]>`null::text`.as("method"),
      reference: sql<string | null>`null::text`.as("reference"),
    })
    .from(receivable)
    .innerJoin(
      salesDocument,
      and(eq(salesDocument.tenantId, receivable.tenantId), eq(salesDocument.id, receivable.documentId)),
    )
    .where(
      and(
        eq(receivable.tenantId, tenantId),
        eq(receivable.customerId, customerId),
        // The same, but this one has an index that also covers what is paid.
        eq(salesDocument.customerId, customerId),
        ofBranch(receivable.branchId),
        // A cash sale never owed anything.
        eq(salesDocument.paymentCondition, "credit"),
      ),
    );
  const collected = tx
    .select({
      kind: sql<Entry["kind"]>`'collection'`.as("kind"),
      rank: sql<number>`2`.as("rank"),
      id: sql<string>`${collection.id}`.as("id"),
      date: sql<string>`${collection.receivedDate}`.as("date"),
      currency: sql<Account["currency"]>`${collection.currency}`.as("currency"),
      amount: sql<string>`-${collection.total}`.as("amount"),
      dueDate: sql<string | null>`null::date`.as("due_date"),
      instalments: sql<number | null>`null::int`.as("instalments"),
      method: sql<Entry["method"]>`${collection.method}`.as("method"),
      reference: sql<string | null>`${collection.reference}`.as("reference"),
    })
    .from(collection)
    .where(
      and(
        eq(collection.tenantId, tenantId),
        eq(collection.customerId, customerId),
        ofBranch(collection.branchId),
        // A voided one was a mistake: with it and its replacement, the customer would seem to have paid twice.
        isNull(collection.voidedAt),
      ),
    );
  const credited = tx
    .select({
      kind: sql<Entry["kind"]>`'credit'`.as("kind"),
      rank: sql<number>`3`.as("rank"),
      id: sql<string>`${receivableCredit.documentId}`.as("id"),
      date: sql<string>`(${receivableCredit.createdAt} at time zone 'America/Lima')::date`.as("date"),
      currency: sql<Account["currency"]>`${receivable.currency}`.as("currency"),
      amount: sql<string>`-${receivableCredit.reduces}`.as("amount"),
      dueDate: sql<string | null>`null::date`.as("due_date"),
      instalments: sql<number | null>`null::int`.as("instalments"),
      method: sql<Entry["method"]>`null::text`.as("method"),
      reference: sql<string | null>`null::text`.as("reference"),
    })
    .from(receivableCredit)
    .innerJoin(
      receivable,
      and(eq(receivable.tenantId, receivableCredit.tenantId), eq(receivable.id, receivableCredit.receivableId)),
    )
    .where(
      and(
        eq(receivableCredit.tenantId, tenantId),
        eq(receivable.customerId, customerId),
        ofBranch(receivable.branchId),
        // Zero when all was paid, as in a cash sale.
        gt(receivableCredit.reduces, "0"),
      ),
    );
  return unionAll(sales, collected, credited).as("movement");
}
type BranchColumn = typeof receivable.branchId | typeof collection.branchId;
type Where = SQL | undefined;

/** The documents of some sales, credit notes and collections, by the id of each one. */
async function documentsOf(tx: Transaction, tenantId: string, entries: Pick<Entry, "kind" | "id">[]) {
  const { id, type, series, number } = salesDocument;
  const idsOf = (collections: boolean) => [
    ...new Set(entries.filter(({ kind }) => (kind === "collection") === collections).map((entry) => entry.id)),
  ];
  const [collections, sales] = [idsOf(true), idsOf(false)];
  const sold = sales.length
    ? await tx
        .select({ of: id, type, series, number })
        .from(salesDocument)
        .where(and(eq(salesDocument.tenantId, tenantId), inArray(id, sales)))
    : [];
  const paid = collections.length
    ? await tx
        .select({ of: sql<string>`${receivablePayment.collectionId}`, type, series, number })
        .from(receivablePayment)
        .innerJoin(
          receivable,
          and(eq(receivable.tenantId, receivablePayment.tenantId), eq(receivable.id, receivablePayment.receivableId)),
        )
        .innerJoin(salesDocument, and(eq(salesDocument.tenantId, receivable.tenantId), eq(id, receivable.documentId)))
        .where(
          and(
            eq(receivablePayment.tenantId, tenantId),
            inArray(receivablePayment.collectionId, collections),
            isNull(receivablePayment.reversesId),
          ),
        )
        .orderBy(asc(series), asc(number))
    : [];
  const byId = new Map<string, Entry["documents"]>();
  for (const { of, ...document } of [...sold, ...paid]) byId.set(of, [...(byId.get(of) ?? []), document]);
  return byId;
}

/** What a customer owed before a period, and each thing that changed it. Soles and dollars never mix. */
export async function getStatement(
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  { customerId, branchId, ...period }: StatementQuery,
): Promise<StatementResponse> {
  const { from, to } = periodOf(period);
  return inSnapshot(db, async (tx) => {
    const ofBranch = (column: BranchColumn) => branches.where(column, branchId);
    const movement = movementsOf(tx, tenantId, customerId, ofBranch);
    const [customer] = await tx
      .select({ id: party.id, name: party.name, docNumber: party.docNumber })
      .from(party)
      .where(and(eq(party.tenantId, tenantId), eq(party.id, customerId)));
    if (!customer) fail(404, "Cliente no encontrado.");
    const openings = await tx
      .select({ currency: movement.currency, amount: sql<string>`sum(${movement.amount})` })
      .from(movement)
      .where(lt(movement.date, from))
      .groupBy(movement.currency);
    const rows = await tx
      .select()
      .from(movement)
      .where(between(movement.date, from, to))
      .orderBy(asc(movement.date), asc(movement.rank), asc(movement.id));
    const documents = await documentsOf(tx, tenantId, rows);

    const accounts = CURRENCIES.flatMap((currency): Account[] => {
      const opening = toAmount(openings.find((row) => row.currency === currency)?.amount ?? "0");
      const own = rows.filter((row) => row.currency === currency);
      if (own.length === 0 && decimal(opening).eq("0")) return [];
      let balance = decimal(opening);
      const entries = own.map(({ rank: _r, currency: _c, ...row }): Entry => {
        balance = balance.plus(decimal(row.amount));
        const amount = toAmount(row.amount);
        return { ...row, amount, balance: toAmount(balance), documents: documents.get(row.id) ?? [] };
      });
      const totalOf = (of: Entry["kind"]) => sum(own.filter(({ kind }) => kind === of).map(({ amount }) => amount));
      return [
        {
          currency,
          opening,
          charged: toAmount(totalOf("sale")),
          collected: toAmount(totalOf("collection").times("-1")),
          credited: toAmount(totalOf("credit").times("-1")),
          closing: toAmount(balance),
          entries,
        },
      ];
    });
    return { customer, from, to, accounts };
  });
}

/** Who owes, how much, and since when. */
export async function listAging(
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  { branchId, customerId, currency, status, page, pageSize }: AgingQuery,
): Promise<AgingResponse> {
  const today = toLimaDateString(new Date());
  return inSnapshot(db, async (tx) => {
    const { amount, dueDate, position } = receivableInstalment;
    // What is left of each instalment, when what was paid is taken from the first ones.
    const due = tx
      .select({
        customerId: sql<string>`${receivable.customerId}`.as("customer_id"),
        currency: receivable.currency,
        dueDate,
        days: sql<number>`${today}::date - ${dueDate}`.as("days"),
        owed: sql<string>`greatest(0, least(${amount}, sum(${amount}) over (partition by ${receivable.id}
          order by ${position}) - ${settled}))`.as("owed"),
      })
      .from(receivableInstalment)
      .innerJoin(
        receivable,
        and(
          eq(receivable.tenantId, receivableInstalment.tenantId),
          eq(receivable.id, receivableInstalment.receivableId),
        ),
      )
      .where(
        and(
          eq(receivableInstalment.tenantId, tenantId),
          branches.where(receivable.branchId, branchId),
          customerId ? eq(receivable.customerId, customerId) : undefined,
          currency ? eq(receivable.currency, currency) : undefined,
          isOwed,
        ),
      )
      .as("due");
    const owedWhen = (days: SQL, name: string) =>
      sql<string>`coalesce(sum(${due.owed}) filter (where ${days}), 0)::numeric(14, 2)`.as(name);
    const debtor = tx
      .select({
        customerId: sql<string>`${due.customerId}`.as("debtor_id"),
        currency: due.currency,
        oldestDueDate: sql<string>`min(${due.dueDate})`.as("oldest_due_date"),
        notDue: owedWhen(sql`${due.days} <= 0`, "not_due"),
        days1to30: owedWhen(sql`${due.days} between 1 and 30`, "days_1_to_30"),
        days31to60: owedWhen(sql`${due.days} between 31 and 60`, "days_31_to_60"),
        days61to90: owedWhen(sql`${due.days} between 61 and 90`, "days_61_to_90"),
        over90: owedWhen(sql`${due.days} > 90`, "over_90"),
        overdue: owedWhen(sql`${due.days} > 0`, "overdue"),
        total: owedWhen(sql`true`, "total"),
      })
      .from(due)
      .where(sql`${due.owed} > 0`)
      .groupBy(due.customerId, due.currency)
      .having(status === "overdue" ? sql`min(${due.dueDate}) < ${today}` : undefined)
      .as("debtor");
    const { notDue, days1to30, days31to60, days61to90, over90, overdue, total } = debtor;
    const buckets = { notDue, days1to30, days31to60, days61to90, over90, overdue, total };
    const all = (column: SQL.Aliased<string>) => sql<string>`sum(${column})`;
    const totals = await tx
      .select({
        count: sql<number>`count(*)::int`,
        currency: debtor.currency,
        notDue: all(notDue),
        days1to30: all(days1to30),
        days31to60: all(days31to60),
        days61to90: all(days61to90),
        over90: all(over90),
        overdue: all(overdue),
        total: all(total),
      })
      .from(debtor)
      .groupBy(debtor.currency)
      // Soles first.
      .orderBy(asc(debtor.currency));
    const debtors = await tx
      .select({
        customer: { id: party.id, name: party.name, docNumber: party.docNumber },
        currency: debtor.currency,
        oldestDueDate: debtor.oldestDueDate,
        ...buckets,
      })
      .from(debtor)
      .innerJoin(party, and(eq(party.tenantId, tenantId), eq(party.id, debtor.customerId)))
      .orderBy(asc(debtor.oldestDueDate), sql`${party.name} collate "es-x-icu"`, asc(party.id), asc(debtor.currency))
      .limit(pageSize)
      .offset((page - 1) * pageSize);
    return {
      page,
      pageSize,
      total: totals.reduce((rows, { count }) => rows + count, 0),
      today,
      totals: totals.map(({ count: _, ...row }) => row),
      debtors,
    };
  });
}
