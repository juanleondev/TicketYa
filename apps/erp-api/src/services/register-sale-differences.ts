import type { ErpSaleCheck } from "@ticketya/contracts";
import { type Database, schema } from "@ticketya/erp-db";
import { amountToCents, centsToAmount, decimal, sum, toAmount } from "@ticketya/erp-db/decimal";
import { limaDayRange, toLimaDateString } from "@ticketya/shared";
import { and, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { BranchAccess } from "../lib/branch-access";
import { fail } from "../lib/errors";
import { ticketya } from "../lib/ticketya";
import {
  MAX_DIFFERENCE_DAYS,
  type RegisterSaleDay,
  type RegisterSaleDifference,
  type RegisterSaleDifferenceKind,
  type RegisterSaleDifferencesQuery,
  type RegisterSaleDifferencesResponse,
} from "../schemas/register-sales";
import { INVALID_STATUSES } from "../schemas/sales-documents";
import type { Bindings } from "../types";
import { isSaleVoid } from "./register-sale-reports";

const { branch, registerSale, salesDocument } = schema;

const DAY_MS = 86_400_000;
const DEFAULT_DAYS = 7;
/** What happened just now may still be on its way: it is not a difference. */
const NORMAL_WAIT_MS = 15 * 60_000;
/** A void with a document waits for SUNAT to accept its credit note. */
const VOID_WAIT_MS = DAY_MS;

type Known = {
  sale: typeof registerSale.$inferSelect;
  document: Pick<typeof salesDocument.$inferSelect, "id" | "type" | "series" | "number" | "status" | "total"> | null;
  /** Nothing valid is left of it, though its status may still wait for that. */
  isVoid: boolean;
};

/** What a sale has different on each side. `known` is null when the ERP does not have it, and `check` when TicketYa does not. */
function compare(check: ErpSaleCheck | null, known: Known | null, now: number): RegisterSaleDifferenceKind[] {
  const isOld = (date: string | Date, wait = NORMAL_WAIT_MS) => now - new Date(date).getTime() > wait;
  if (!check) return known && known.sale.status !== "awaiting_sale" ? ["not_in_registers"] : [];
  if (!known || known.sale.status === "awaiting_sale") {
    // Neither side counts one that was void before it left.
    if (!known && check.void && check.delivery !== "confirmed") return [];
    return isOld(check.receivedAt) ? ["not_arrived"] : [];
  }
  const { sale, document, isVoid } = known;
  const kinds: RegisterSaleDifferenceKind[] = [];
  if (check.void) {
    const inProgress = sale.status === "void_pending" && !sale.documentProblem;
    if (!isVoid && isOld(check.void.at, inProgress ? VOID_WAIT_MS : NORMAL_WAIT_MS)) kinds.push("voided_in_registers");
  } else if (sale.voidedAt) kinds.push("voided_in_erp");
  else if (sale.requestedDocument || check.requestedDocument) {
    const isInvalid = document && (INVALID_STATUSES as readonly string[]).includes(document.status);
    if ((!document || isInvalid) && isOld(sale.createdAt)) kinds.push("no_document");
  }
  const total = centsToAmount(check.total);
  const others = [sale.total, sale.voidedAt ? null : document?.total];
  if (others.some((other) => other && !decimal(other).eq(total))) kinds.push("other_total");
  return kinds;
}

function rangeOf({ from, to }: RegisterSaleDifferencesQuery, now: number) {
  const shift = (day: string, days: number) => new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);
  const today = toLimaDateString(now);
  // Until today, as in the other lists. One that starts later has no sales yet.
  const last = to ?? (from && from > today ? from : today);
  const first = from ?? shift(last, 1 - DEFAULT_DAYS);
  return { from: first, to: last };
}

/**
 * Compares the sales of the registers, as TicketYa has them now, with those of the ERP. It is worked out each time:
 * a saved report would still show what was already solved. The sales left out of the ERP on purpose are not in it.
 */
export async function findDifferences(
  db: Database,
  env: Bindings,
  tenantId: string,
  branches: BranchAccess,
  query: RegisterSaleDifferencesQuery,
  now = Date.now(),
): Promise<RegisterSaleDifferencesResponse> {
  const days = rangeOf(query, now);
  const { start, end } = limaDayRange(days.from, days.to);
  if (end.getTime() - start.getTime() > MAX_DIFFERENCE_DAYS * DAY_MS)
    fail(400, `Elige como máximo ${MAX_DIFFERENCE_DAYS} días.`);
  // Every one, to tell the sales of another branch from those of none.
  const places = await db
    .select({
      id: branch.id,
      storeId: branch.storeId,
      deletedAt: branch.deletedAt,
      isChosen: sql<boolean>`coalesce(${branches.where(branch.id, query.branchId) ?? true}, false)`,
    })
    .from(branch)
    .where(eq(branch.tenantId, tenantId));
  const ids = new Set(places.flatMap(({ id, isChosen }) => (isChosen ? [id] : [])));
  const byStore = new Map(
    places.flatMap(({ id, storeId, deletedAt }) => (storeId && !deletedAt ? [[storeId, id] as const] : [])),
  );
  const seesAll = !query.branchId && branches.scope.read === "all";

  // The ERP first: what a register sells in between is then new in TicketYa, and not missing there.
  // Of every branch: one of another would look as if it had not arrived.
  const rows = await db
    .select({
      sale: registerSale,
      document: {
        id: salesDocument.id,
        type: salesDocument.type,
        series: salesDocument.series,
        number: salesDocument.number,
        status: salesDocument.status,
        total: salesDocument.total,
      },
    })
    .from(registerSale)
    .leftJoin(
      salesDocument,
      and(eq(salesDocument.tenantId, registerSale.tenantId), eq(salesDocument.id, registerSale.documentId)),
    )
    .where(
      and(
        eq(registerSale.tenantId, tenantId),
        // Those whose void came alone have no date.
        or(and(gte(registerSale.soldAt, start), lt(registerSale.soldAt, end)), isNull(registerSale.soldAt)),
      ),
    );
  const credited = await readCredited(
    db,
    tenantId,
    rows.flatMap(({ sale, document }) => (sale.status === "void_pending" && document ? [document.id] : [])),
  );
  const checks = await ticketya(env).listSales(tenantId, { from: start, to: end });

  const known = new Map(
    rows.map((row): [string, Known] => {
      const isVoid = isSaleVoid(row.sale, row.document, credited.get(row.document?.id ?? "") ?? 0);
      return [row.sale.saleNoteId, { ...row, isVoid }];
    }),
  );
  const pairs = checks.map((check) => {
    const id = check.saleNoteId.toLowerCase();
    const row = known.get(id) ?? null;
    known.delete(id);
    return { check, row };
  });
  const all = [...pairs, ...[...known.values()].map((row) => ({ check: null, row }))];

  const perDay = new Map<string, { registers: string[]; erp: string[]; differences: number; inProgress: number }>();
  const differences: RegisterSaleDifference[] = [];
  let withoutBranch = 0;
  for (const { check, row } of all) {
    const sale = row?.sale;
    const soldAt = sale?.soldAt?.toISOString() ?? check?.issuedAt;
    // Its void came alone, for a sale of another day.
    if (!soldAt) continue;
    const storeId = check?.store.id ?? sale?.storeId ?? "";
    const branchId = sale?.branchId ?? byStore.get(storeId) ?? null;
    const kinds = compare(check, row, now);
    if (branchId ? !ids.has(branchId) : !seesAll) {
      if (!branchId && branches.scope.read === "all" && kinds.length > 0) withoutBranch += 1;
      continue;
    }

    const day = toLimaDateString(soldAt);
    const totals = perDay.get(day) ?? { registers: [], erp: [], differences: 0, inProgress: 0 };
    perDay.set(day, totals);
    const registerTotal = check ? centsToAmount(check.total) : null;
    const inRegisters = registerTotal && !check?.void ? registerTotal : null;
    const inErp = sale?.total && !row?.isVoid ? sale.total : null;
    if (inRegisters) totals.registers.push(inRegisters);
    if (inErp) totals.erp.push(inErp);
    if (kinds.length > 0) totals.differences += 1;
    // Only one side has it, and it is too soon to say that something is wrong.
    else if (!inRegisters !== !inErp) totals.inProgress += 1;
    for (const kind of kinds) {
      const delivery = { not_arrived: check?.delivery, voided_in_registers: check?.void?.delivery }[kind as string];
      differences.push({
        kind,
        saleNoteId: check?.saleNoteId ?? sale?.saleNoteId ?? "",
        registerSaleId: sale?.id ?? null,
        series: check?.series ?? sale?.series ?? "",
        number: check?.number ?? sale?.number ?? 0,
        store: check?.store ?? { id: storeId, name: sale?.storeName ?? "" },
        branchId,
        soldAt,
        registerTotal,
        erpTotal: sale?.total ?? null,
        delivery: delivery ?? null,
        // Of a sale that is not void there, it says nothing of its void.
        problem: kind === "voided_in_registers" && !sale?.voidedAt ? null : (sale?.documentProblemDetail ?? null),
        document: (row?.document ?? null) as RegisterSaleDifference["document"],
      });
    }
  }
  const side = (amounts: string[]) => ({ sales: amounts.length, total: toAmount(sum(amounts)) });
  return {
    ...days,
    days: [...perDay]
      .map(
        ([day, { registers, erp, ...counts }]): RegisterSaleDay => ({
          day,
          registers: side(registers),
          erp: side(erp),
          ...counts,
        }),
      )
      .sort((a, b) => b.day.localeCompare(a.day)),
    differences: differences.sort((a, b) => (b.soldAt ?? "").localeCompare(a.soldAt ?? "")),
    withoutBranch,
  };
}

/** Cents of the accepted credit notes of each document. */
async function readCredited(db: Database, tenantId: string, ids: string[]): Promise<Map<string, number>> {
  const credited = new Map<string, number>();
  if (ids.length === 0) return credited;
  const notes = await db
    .select({ affectedId: salesDocument.affectedId, total: salesDocument.total })
    .from(salesDocument)
    .where(
      and(
        eq(salesDocument.tenantId, tenantId),
        inArray(salesDocument.affectedId, ids),
        eq(salesDocument.status, "accepted"),
      ),
    );
  for (const { affectedId, total } of notes)
    if (affectedId) credited.set(affectedId, (credited.get(affectedId) ?? 0) + amountToCents(total));
  return credited;
}
