import { type Database, schema } from "@ticketya/db";
import {
  type CashMovement,
  type CashMovementInput,
  type CashMovementsQuery,
  type CashMovementsResponse,
  type CashSummaryQuery,
  type CashSummaryRow,
  LIMA_UTC_OFFSET_MINUTES,
  limaDayRange,
  newId,
  outstandingAmount,
  type PosOpenLoan,
  type SyncPushResponse,
} from "@ticketya/shared";
import { and, asc, type Column, count, desc, eq, gte, inArray, lt, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { fail, isUniqueViolation } from "../lib/errors";
import { storeLabel } from "./stores";

const { auditLog, cashMovement, domainEvent, member, paymentMethod, register, saleNote, saleNotePayment, store, user } =
  schema;

/** Rejection reasons shown to sellers in the POS (Spanish). */
export const CASH_MOVEMENT_REJECTION = {
  wrongRegister: "El movimiento no pertenece a esta caja.",
  unknownSeller: "El vendedor no pertenece a este negocio.",
  loanNotFound: "No se encontró el préstamo que se quiere devolver.",
  overRepayment: "La devolución supera lo que se debe del préstamo.",
  duplicateId: "El identificador del movimiento ya existe.",
} as const;

/** What a loan has in the push validation: stored on the server or accepted earlier in the batch. */
interface KnownLoan {
  storeId: string;
  amount: number;
  repaid: number;
}

/** Fields that must match for a stored movement to count as the same one being retried. */
type MovementIdentity = Pick<
  typeof cashMovement.$inferSelect,
  "registerId" | "userId" | "direction" | "reason" | "amount" | "relatedMovementId"
>;

function sameMovement(stored: MovementIdentity, input: CashMovementInput): boolean {
  return (
    stored.registerId === input.registerId &&
    stored.userId === input.userId &&
    stored.direction === input.direction &&
    stored.reason === input.reason &&
    stored.amount === input.amount &&
    (stored.relatedMovementId ?? null) === (input.relatedMovementId ?? null)
  );
}

/**
 * Stores cash movements pushed from a register. Idempotent: movements that
 * already exist are reported as accepted so devices can safely retry. Batches
 * are at most 50 movements (`posCashMovementsRequestSchema`), which keeps every
 * `IN (...)` below under D1's 100 bound-parameter limit.
 *
 * Repayments are checked against what their loan still owes, counting the
 * repayments accepted earlier in the same batch, so two registers that took
 * the same repayment offline cannot both get it in. A loan and its repayment
 * may travel in one batch (the device pushes in order).
 */
export async function pushCashMovements(
  db: Database,
  tenantId: string,
  movements: CashMovementInput[],
  device: { registerId: string; storeId: string },
): Promise<SyncPushResponse> {
  const result: SyncPushResponse = { accepted: [], rejected: [] };
  if (movements.length === 0) return result;

  const userIds = [...new Set(movements.map((m) => m.userId))];
  const loanIds = [...new Set(movements.flatMap((m) => (m.relatedMovementId ? [m.relatedMovementId] : [])))];
  const [existing, members, loans, repayments] = await Promise.all([
    db
      .select()
      .from(cashMovement)
      .where(
        and(
          eq(cashMovement.tenantId, tenantId),
          inArray(
            cashMovement.id,
            movements.map((m) => m.id),
          ),
        ),
      ),
    db
      .select({ userId: member.userId })
      .from(member)
      .where(and(eq(member.organizationId, tenantId), inArray(member.userId, userIds))),
    loanIds.length === 0
      ? []
      : db
          .select({ id: cashMovement.id, storeId: cashMovement.storeId, amount: cashMovement.amount })
          .from(cashMovement)
          .where(
            and(
              eq(cashMovement.tenantId, tenantId),
              inArray(cashMovement.id, loanIds),
              eq(cashMovement.reason, "loan"),
              eq(cashMovement.status, "active"),
            ),
          ),
    loanIds.length === 0
      ? []
      : db
          .select({ loanId: cashMovement.relatedMovementId, repaid: sql<number>`sum(${cashMovement.amount})` })
          .from(cashMovement)
          .where(
            and(
              eq(cashMovement.tenantId, tenantId),
              inArray(cashMovement.relatedMovementId, loanIds),
              eq(cashMovement.status, "active"),
            ),
          )
          .groupBy(cashMovement.relatedMovementId),
  ]);

  const existingById = new Map<string, MovementIdentity>(existing.map((row) => [row.id, row]));
  const memberIds = new Set(members.map((row) => row.userId));
  const repaidByLoan = new Map(repayments.map((row) => [row.loanId, Number(row.repaid)]));
  const knownLoans = new Map<string, KnownLoan>(
    loans.map((row) => [row.id, { storeId: row.storeId, amount: row.amount, repaid: repaidByLoan.get(row.id) ?? 0 }]),
  );

  for (const movement of movements) {
    const reject = (reason: string) => result.rejected.push({ id: movement.id, reason });
    const stored = existingById.get(movement.id);
    if (stored) {
      if (sameMovement(stored, movement)) result.accepted.push(movement.id);
      else reject(CASH_MOVEMENT_REJECTION.duplicateId);
      continue;
    }

    if (movement.registerId !== device.registerId || movement.storeId !== device.storeId) {
      reject(CASH_MOVEMENT_REJECTION.wrongRegister);
      continue;
    }
    if (!memberIds.has(movement.userId)) {
      reject(CASH_MOVEMENT_REJECTION.unknownSeller);
      continue;
    }
    const loan = movement.relatedMovementId ? knownLoans.get(movement.relatedMovementId) : undefined;
    if (movement.reason === "loan_repayment") {
      if (!loan || loan.storeId !== movement.storeId) {
        reject(CASH_MOVEMENT_REJECTION.loanNotFound);
        continue;
      }
      if (movement.amount > outstandingAmount(loan.amount, [loan.repaid])) {
        reject(CASH_MOVEMENT_REJECTION.overRepayment);
        continue;
      }
    }

    try {
      await db.batch([
        db.insert(cashMovement).values({
          id: movement.id,
          tenantId,
          storeId: movement.storeId,
          registerId: movement.registerId,
          userId: movement.userId,
          direction: movement.direction,
          reason: movement.reason,
          amount: movement.amount,
          counterparty: movement.counterparty ?? null,
          note: movement.note ?? null,
          relatedMovementId: movement.relatedMovementId ?? null,
          occurredAt: new Date(movement.occurredAt),
        }),
        db.insert(domainEvent).values({
          id: newId(),
          tenantId,
          type: "cash_movement.recorded",
          aggregateId: movement.id,
          payload: {
            id: movement.id,
            registerId: movement.registerId,
            direction: movement.direction,
            reason: movement.reason,
            amount: movement.amount,
            relatedMovementId: movement.relatedMovementId ?? null,
          },
        }),
        db.insert(auditLog).values({
          id: newId(),
          tenantId,
          userId: movement.userId,
          registerId: movement.registerId,
          action: "record",
          entity: "cash_movement",
          entityId: movement.id,
          data: { direction: movement.direction, reason: movement.reason, amount: movement.amount },
        }),
      ]);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // Stored concurrently (a retry, or two tabs of one device pushing at once): accepted if it is the same movement.
      const concurrent = await db.query.cashMovement.findFirst({
        where: and(eq(cashMovement.tenantId, tenantId), eq(cashMovement.id, movement.id)),
      });
      if (!concurrent || !sameMovement(concurrent, movement)) {
        reject(CASH_MOVEMENT_REJECTION.duplicateId);
        continue;
      }
    }
    result.accepted.push(movement.id);
    // A repeated id later in the batch is a retry of this one, not a second repayment.
    existingById.set(movement.id, { ...movement, relatedMovementId: movement.relatedMovementId ?? null });
    // Later repayments in the batch count this one, or may point to this loan.
    if (loan) loan.repaid += movement.amount;
    if (movement.reason === "loan") {
      knownLoans.set(movement.id, { storeId: movement.storeId, amount: movement.amount, repaid: 0 });
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// Queries

const voider = alias(user, "voider");

/** Sum of the active repayments of the `cash_movement` row in the outer query. */
const repaidSql = sql<number>`(select coalesce(sum(r.amount), 0) from cash_movement r where r.tenant_id = ${cashMovement.tenantId} and r.related_movement_id = ${cashMovement.id} and r.status = 'active')`;

/** Active loans that still owe money. */
const openLoanCondition = and(
  eq(cashMovement.reason, "loan"),
  eq(cashMovement.status, "active"),
  sql`${repaidSql} < ${cashMovement.amount}`,
) as SQL;

/** Lima calendar day (`YYYY-MM-DD`) of a `timestamp_ms` column, in SQL. */
function limaDaySql(column: Column): SQL<string> {
  // A constant, inlined so the same expression can be selected and grouped by.
  const offsetSeconds = sql.raw(String(LIMA_UTC_OFFSET_MINUTES * 60));
  return sql<string>`date(${column} / 1000 + ${offsetSeconds}, 'unixepoch')`;
}

/** Active loans of a store with something still to pay back, oldest first (POS bootstrap). */
export async function listOpenLoans(db: Database, tenantId: string, storeId: string): Promise<PosOpenLoan[]> {
  const rows = await db
    .select({
      id: cashMovement.id,
      registerId: cashMovement.registerId,
      registerName: register.name,
      userId: cashMovement.userId,
      userName: user.name,
      counterparty: cashMovement.counterparty,
      amount: cashMovement.amount,
      repaid: repaidSql,
      note: cashMovement.note,
      occurredAt: cashMovement.occurredAt,
    })
    .from(cashMovement)
    .innerJoin(register, eq(register.id, cashMovement.registerId))
    .innerJoin(user, eq(user.id, cashMovement.userId))
    .where(and(eq(cashMovement.tenantId, tenantId), eq(cashMovement.storeId, storeId), openLoanCondition))
    .orderBy(asc(cashMovement.occurredAt));
  return rows.map(({ repaid, ...row }) => ({
    ...row,
    counterparty: row.counterparty ?? "",
    outstanding: outstandingAmount(row.amount, [Number(repaid)]),
    occurredAt: row.occurredAt.toISOString(),
  }));
}

/** Filters shared by the admin list and the Excel export (occurredAt in Lima days). */
export function cashMovementFilters(
  tenantId: string,
  filters: Omit<Partial<CashMovementsQuery>, "page" | "pageSize" | "storeId" | "userId"> & {
    storeId?: string | null;
    userId?: string | null;
  },
): SQL {
  const conditions: SQL[] = [eq(cashMovement.tenantId, tenantId)];
  if (filters.from || filters.to) {
    const { start, end } = limaDayRange(filters.from ?? "2000-01-01", filters.to ?? "2999-12-31");
    if (filters.from) conditions.push(gte(cashMovement.occurredAt, start));
    if (filters.to) conditions.push(lt(cashMovement.occurredAt, end));
  }
  if (filters.storeId) conditions.push(eq(cashMovement.storeId, filters.storeId));
  if (filters.registerId) conditions.push(eq(cashMovement.registerId, filters.registerId));
  if (filters.userId) conditions.push(eq(cashMovement.userId, filters.userId));
  if (filters.direction) conditions.push(eq(cashMovement.direction, filters.direction));
  if (filters.reason) conditions.push(eq(cashMovement.reason, filters.reason));
  if (filters.status) conditions.push(eq(cashMovement.status, filters.status));
  if (filters.openLoans) conditions.push(openLoanCondition);
  return and(...conditions) as SQL;
}

function selectCashMovements(db: Database) {
  return db
    .select({
      id: cashMovement.id,
      storeId: cashMovement.storeId,
      storeName: storeLabel,
      registerId: cashMovement.registerId,
      registerName: register.name,
      userId: cashMovement.userId,
      userName: user.name,
      direction: cashMovement.direction,
      reason: cashMovement.reason,
      amount: cashMovement.amount,
      counterparty: cashMovement.counterparty,
      note: cashMovement.note,
      relatedMovementId: cashMovement.relatedMovementId,
      status: cashMovement.status,
      repaid: repaidSql,
      occurredAt: cashMovement.occurredAt,
      receivedAt: cashMovement.receivedAt,
      voidedAt: cashMovement.voidedAt,
      voidedByName: voider.name,
      voidReason: cashMovement.voidReason,
    })
    .from(cashMovement)
    .innerJoin(register, eq(register.id, cashMovement.registerId))
    .innerJoin(store, eq(store.id, cashMovement.storeId))
    .innerJoin(user, eq(user.id, cashMovement.userId))
    .leftJoin(voider, eq(voider.id, cashMovement.voidedBy));
}

type CashMovementRow = Awaited<ReturnType<ReturnType<typeof selectCashMovements>["where"]>>[number];

function toCashMovement({ repaid, ...row }: CashMovementRow): CashMovement {
  return {
    ...row,
    // A voided loan is not owed anymore.
    outstanding:
      row.reason !== "loan" ? null : row.status === "voided" ? 0 : outstandingAmount(row.amount, [Number(repaid)]),
    occurredAt: row.occurredAt.toISOString(),
    receivedAt: row.receivedAt.toISOString(),
    voidedAt: row.voidedAt?.toISOString() ?? null,
  };
}

export async function listCashMovements(
  db: Database,
  tenantId: string,
  query: CashMovementsQuery,
): Promise<CashMovementsResponse> {
  const where = cashMovementFilters(tenantId, query);
  const [rows, [total]] = await Promise.all([
    selectCashMovements(db)
      .where(where)
      .orderBy(desc(cashMovement.occurredAt), desc(cashMovement.id))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize),
    db.select({ value: count() }).from(cashMovement).where(where),
  ]);
  return {
    page: query.page,
    pageSize: query.pageSize,
    total: total?.value ?? 0,
    cashMovements: rows.map(toCashMovement),
  };
}

export async function getCashMovement(db: Database, tenantId: string, id: string): Promise<CashMovement> {
  const [row] = await selectCashMovements(db).where(and(eq(cashMovement.tenantId, tenantId), eq(cashMovement.id, id)));
  if (!row) fail(404, "Movimiento de caja no encontrado.");
  return toCashMovement(row);
}

/**
 * Expected cash per register per Lima day: cash payments of issued sale notes
 * plus active `in` movements minus active `out` movements. Only registers and
 * days with activity are returned, newest day first.
 */
export async function getCashSummary(
  db: Database,
  tenantId: string,
  query: CashSummaryQuery,
): Promise<CashSummaryRow[]> {
  const { start, end } = limaDayRange(query.from, query.to);
  const saleDay = limaDaySql(saleNote.issuedAt);
  const movementDay = limaDaySql(cashMovement.occurredAt);
  const movementRange = and(
    eq(cashMovement.tenantId, tenantId),
    gte(cashMovement.occurredAt, start),
    lt(cashMovement.occurredAt, end),
    query.storeId ? eq(cashMovement.storeId, query.storeId) : undefined,
    query.registerId ? eq(cashMovement.registerId, query.registerId) : undefined,
  );

  const [sales, movements, openLoans, registers] = await Promise.all([
    db
      .select({
        registerId: saleNote.registerId,
        day: saleDay,
        amount: sql<number>`sum(${saleNotePayment.amount})`,
      })
      .from(saleNotePayment)
      .innerJoin(saleNote, eq(saleNote.id, saleNotePayment.saleNoteId))
      .innerJoin(paymentMethod, eq(paymentMethod.id, saleNotePayment.paymentMethodId))
      .where(
        and(
          eq(saleNote.tenantId, tenantId),
          eq(saleNote.status, "issued"),
          eq(paymentMethod.kind, "cash"),
          gte(saleNote.issuedAt, start),
          lt(saleNote.issuedAt, end),
          query.storeId ? eq(saleNote.storeId, query.storeId) : undefined,
          query.registerId ? eq(saleNote.registerId, query.registerId) : undefined,
        ),
      )
      .groupBy(saleNote.registerId, saleDay),
    db
      .select({
        registerId: cashMovement.registerId,
        day: movementDay,
        cashIn: sql<number>`sum(case when ${cashMovement.direction} = 'in' then ${cashMovement.amount} else 0 end)`,
        cashOut: sql<number>`sum(case when ${cashMovement.direction} = 'out' then ${cashMovement.amount} else 0 end)`,
      })
      .from(cashMovement)
      .where(and(movementRange, eq(cashMovement.status, "active")))
      .groupBy(cashMovement.registerId, movementDay),
    db
      .select({
        registerId: cashMovement.registerId,
        day: movementDay,
        count: count(),
        outstanding: sql<number>`sum(${cashMovement.amount} - ${repaidSql})`,
      })
      .from(cashMovement)
      .where(and(movementRange, openLoanCondition))
      .groupBy(cashMovement.registerId, movementDay),
    db
      .select({
        id: register.id,
        name: register.name,
        series: register.series,
        storeId: store.id,
        storeName: storeLabel,
      })
      .from(register)
      .innerJoin(store, eq(store.id, register.storeId))
      .where(eq(register.tenantId, tenantId)),
  ]);

  const registerById = new Map(registers.map((row) => [row.id, row]));
  const rows = new Map<string, CashSummaryRow>();
  const rowFor = (registerId: string, day: string) => {
    const key = `${registerId}|${day}`;
    let row = rows.get(key);
    if (!row) {
      const reg = registerById.get(registerId);
      row = {
        storeId: reg?.storeId ?? "",
        storeName: reg?.storeName ?? "",
        registerId,
        registerName: reg?.name ?? "",
        series: reg?.series ?? "",
        date: day,
        cashSales: 0,
        cashIn: 0,
        cashOut: 0,
        expected: 0,
        openLoansCount: 0,
        openLoansAmount: 0,
      };
      rows.set(key, row);
    }
    return row;
  };
  for (const sale of sales) rowFor(sale.registerId, sale.day).cashSales = Number(sale.amount);
  for (const movement of movements) {
    const row = rowFor(movement.registerId, movement.day);
    row.cashIn = Number(movement.cashIn);
    row.cashOut = Number(movement.cashOut);
  }
  for (const loan of openLoans) {
    const row = rowFor(loan.registerId, loan.day);
    row.openLoansCount = loan.count;
    row.openLoansAmount = Number(loan.outstanding);
  }

  return [...rows.values()]
    .map((row) => ({ ...row, expected: row.cashSales + row.cashIn - row.cashOut }))
    .sort(
      (a, b) =>
        b.date.localeCompare(a.date) ||
        a.storeName.localeCompare(b.storeName, "es") ||
        a.registerName.localeCompare(b.registerName, "es"),
    );
}

/**
 * Voids a movement (admin). A loan with active repayments is refused until
 * those repayments are voided, so the outstanding amount stays consistent.
 */
export async function voidCashMovement(
  db: Database,
  tenantId: string,
  userId: string,
  id: string,
  reason: string,
): Promise<CashMovement> {
  const current = await db.query.cashMovement.findFirst({
    where: and(eq(cashMovement.tenantId, tenantId), eq(cashMovement.id, id)),
    columns: { status: true, reason: true, registerId: true, amount: true, direction: true },
  });
  if (!current) fail(404, "Movimiento de caja no encontrado.");
  if (current.status === "voided") fail(409, "El movimiento ya está anulado.");
  if (current.reason === "loan") {
    const [repayments] = await db
      .select({ value: count() })
      .from(cashMovement)
      .where(
        and(
          eq(cashMovement.tenantId, tenantId),
          eq(cashMovement.relatedMovementId, id),
          eq(cashMovement.status, "active"),
        ),
      );
    if ((repayments?.value ?? 0) > 0) fail(409, "Primero anula las devoluciones de este préstamo.");
  }

  const now = new Date();
  await db.batch([
    db
      .update(cashMovement)
      .set({ status: "voided", voidedAt: now, voidedBy: userId, voidReason: reason })
      .where(and(eq(cashMovement.tenantId, tenantId), eq(cashMovement.id, id), eq(cashMovement.status, "active"))),
    db.insert(domainEvent).values({
      id: newId(),
      tenantId,
      type: "cash_movement.voided",
      aggregateId: id,
      payload: { id, direction: current.direction, reason: current.reason, amount: current.amount, voidReason: reason },
    }),
    db.insert(auditLog).values({
      id: newId(),
      tenantId,
      userId,
      registerId: current.registerId,
      action: "void",
      entity: "cash_movement",
      entityId: id,
      data: { reason },
    }),
  ]);
  return getCashMovement(db, tenantId, id);
}
