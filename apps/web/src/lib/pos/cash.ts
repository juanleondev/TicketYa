import {
  CASH_MOVEMENT_REASON_LABELS,
  type CashMovementDirection,
  type CashMovementInput,
  type CashMovementReason,
  type Cents,
  formatLimaDateTime,
  formatPEN,
  outstandingAmount,
  type PaymentMethod,
  type PosOpenLoan,
  type TicketWidth,
  toLimaDateString,
} from "@ticketya/shared";
import { type LocalCashMovement, type LocalSaleNote, localDb } from "../local-db";
import { parseSoles } from "./money";
import type { TicketContext } from "./ticket";

/**
 * Cash movements at the register: recording them offline, the expected cash
 * of the day and the loans still to collect, all computed from Dexie so they
 * work without network. The admin panel computes the same figures from D1.
 */

/** Quick amount buttons of the movement dialog, in céntimos. */
export const QUICK_CASH_AMOUNTS: readonly Cents[] = [1000, 2000, 5000, 10000, 20000];

/** Reasons that name the person who got or paid back the money. */
export function needsCounterparty(reason: CashMovementReason): boolean {
  return reason === "loan" || reason === "loan_repayment";
}

/**
 * Stores a movement and queues it for sync in one Dexie transaction, like
 * `issueSaleNote`. Works offline. `movement` must already be valid
 * (`cashMovementInputSchema`).
 */
export async function recordCashMovement(movement: CashMovementInput, sellerName: string): Promise<LocalCashMovement> {
  return localDb.transaction("rw", [localDb.cashMovements, localDb.outbox], async () => {
    const local: LocalCashMovement = { ...movement, syncStatus: "pending", sellerName };
    await localDb.cashMovements.add(local);
    await localDb.outbox.add({
      type: "cash_movement.push",
      entityId: local.id,
      createdAt: new Date().toISOString(),
      attempts: 0,
    });
    return local;
  });
}

// ---------------------------------------------------------------------------
// Expected cash of the day

export interface CashDaySummary {
  /** Cash payments of the day's notes (pending or synced). */
  cashSales: Cents;
  cashIn: Cents;
  cashOut: Cents;
  /** `cashSales + cashIn - cashOut`; negative if more went out than came in. */
  expected: number;
}

export interface CashDayInput {
  /** Lima day, `YYYY-MM-DD`. */
  day: string;
  registerId: string;
  saleNotes: ReadonlyArray<Pick<LocalSaleNote, "registerId" | "issuedAt" | "payments" | "syncStatus">>;
  movements: ReadonlyArray<
    Pick<LocalCashMovement, "registerId" | "occurredAt" | "direction" | "amount" | "syncStatus">
  >;
  /** Methods by id, to tell which payments were cash (`kind: "cash"`). */
  paymentMethods: ReadonlyArray<Pick<PaymentMethod, "id" | "kind">>;
}

/**
 * Expected cash of one register on one Lima day, from what this device
 * recorded: cash sales + ingresos − salidas. Rejected notes and movements
 * never reached the server, so they do not count. Nor does a repeated one
 * until an administrator records it, as in the panel.
 */
export function summarizeCashDay({
  day,
  registerId,
  saleNotes,
  movements,
  paymentMethods,
}: CashDayInput): CashDaySummary {
  const cashMethods = new Set(paymentMethods.filter((method) => method.kind === "cash").map((method) => method.id));
  const apart = new Set<LocalSaleNote["syncStatus"]>(["rejected", "held", "discarded"]);
  const counts = (record: { registerId: string; syncStatus: LocalSaleNote["syncStatus"] }, at: string) =>
    record.registerId === registerId && !apart.has(record.syncStatus) && toLimaDateString(at) === day;

  let cashSales = 0;
  for (const note of saleNotes) {
    if (!counts(note, note.issuedAt)) continue;
    for (const payment of note.payments) {
      if (cashMethods.has(payment.paymentMethodId)) cashSales += payment.amount;
    }
  }
  let cashIn = 0;
  let cashOut = 0;
  for (const movement of movements) {
    if (!counts(movement, movement.occurredAt)) continue;
    if (movement.direction === "in") cashIn += movement.amount;
    else cashOut += movement.amount;
  }
  return { cashSales, cashIn, cashOut, expected: cashSales + cashIn - cashOut };
}

// ---------------------------------------------------------------------------
// Loans to collect

export interface OpenLoanView {
  id: string;
  counterparty: string;
  amount: Cents;
  /** What is still owed, counting the repayments this device has not synced yet. */
  outstanding: Cents;
  note: string | null;
  occurredAt: string;
  /** Register and seller that lent the money; null for loans only on this device. */
  registerName: string | null;
  userName: string | null;
  /** The last bootstrap does not include it yet (pending, or synced after it). */
  local: boolean;
}

export interface OpenLoansInput {
  /** `openLoans` of the last bootstrap (every register of the store). */
  serverLoans: readonly PosOpenLoan[];
  /** When that bootstrap was requested (`bootstrapAt`); undefined if never. */
  bootstrapAt: string | undefined;
  /** Movements recorded on this device. */
  movements: readonly LocalCashMovement[];
  /** Register of this device; local loans of another register cannot be pushed with this token. */
  registerId: string;
}

/**
 * Loans with something still to pay back: the bootstrap's `openLoans` merged
 * with the loans and repayments this device recorded after that bootstrap.
 * A movement synced before the bootstrap was requested is already counted in
 * it, so a loan of this device missing from it was paid back (or voided).
 * Oldest first.
 */
export function openLoansView({ serverLoans, bootstrapAt, movements, registerId }: OpenLoansInput): OpenLoanView[] {
  const knownToServer = (movement: LocalCashMovement) =>
    movement.syncStatus === "synced" &&
    bootstrapAt !== undefined &&
    movement.syncedAt !== undefined &&
    movement.syncedAt <= bootstrapAt;
  const live = movements.filter((movement) => movement.syncStatus !== "rejected");
  const repaymentsOf = (loanId: string, onlyUnknown: boolean) =>
    live.filter(
      (movement) =>
        movement.reason === "loan_repayment" &&
        movement.relatedMovementId === loanId &&
        !(onlyUnknown && knownToServer(movement)),
    );

  const views = new Map<string, OpenLoanView>();
  for (const loan of serverLoans) {
    views.set(loan.id, {
      id: loan.id,
      counterparty: loan.counterparty,
      amount: loan.amount,
      outstanding: outstandingAmount(loan.outstanding, repaymentsOf(loan.id, true)),
      note: loan.note,
      occurredAt: loan.occurredAt,
      registerName: loan.registerName,
      userName: loan.userName,
      local: false,
    });
  }
  for (const loan of live) {
    if (loan.reason !== "loan" || loan.registerId !== registerId || knownToServer(loan) || views.has(loan.id)) continue;
    views.set(loan.id, {
      id: loan.id,
      counterparty: loan.counterparty ?? "",
      amount: loan.amount,
      outstanding: outstandingAmount(loan.amount, repaymentsOf(loan.id, false)),
      note: loan.note ?? null,
      occurredAt: loan.occurredAt,
      registerName: null,
      userName: loan.sellerName ?? null,
      local: true,
    });
  }
  return [...views.values()]
    .filter((loan) => loan.outstanding > 0)
    .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
}

// ---------------------------------------------------------------------------
// Movement dialog

export interface CashMovementForm {
  direction: CashMovementDirection;
  reason: CashMovementReason;
  /** Soles as typed. */
  amount: string;
  counterparty: string;
  note: string;
  /** Loan a repayment pays back. */
  loanId: string | null;
}

export type CashMovementFormCheck =
  | {
      ok: true;
      amount: Cents;
      counterparty: string | null;
      note: string | null;
      relatedMovementId: string | null;
    }
  | { ok: false; error: string };

/** Validates the dialog before building the movement (Spanish messages for the seller). */
export function checkCashMovementForm(
  form: CashMovementForm,
  openLoans: readonly OpenLoanView[],
): CashMovementFormCheck {
  const amount = parseSoles(form.amount);
  if (amount === null || amount <= 0) return { ok: false, error: "Ingresa un monto mayor a cero." };
  const counterparty = form.counterparty.trim();
  if (needsCounterparty(form.reason) && counterparty === "") {
    return { ok: false, error: "Indica el nombre de la persona." };
  }
  const note = form.note.trim();
  if (note.length > 200) return { ok: false, error: "La nota puede tener hasta 200 caracteres." };

  let relatedMovementId: string | null = null;
  if (form.reason === "loan_repayment") {
    if (!form.loanId) return { ok: false, error: "Elige el préstamo que se devuelve." };
    const loan = openLoans.find((open) => open.id === form.loanId);
    if (!loan) return { ok: false, error: "Ese préstamo ya no tiene saldo por cobrar." };
    if (amount > loan.outstanding) {
      return { ok: false, error: `La devolución supera lo que se debe (${formatPEN(loan.outstanding)}).` };
    }
    relatedMovementId = loan.id;
  }
  return {
    ok: true,
    amount,
    counterparty: needsCounterparty(form.reason) ? counterparty.slice(0, 120) : null,
    note: note === "" ? null : note,
    relatedMovementId,
  };
}

// ---------------------------------------------------------------------------
// Printed voucher

/** Everything the printed voucher shows, already formatted (Spanish, soles, Lima time). */
export interface CashVoucherData {
  width: TicketWidth;
  logoDataUrl: string | null;
  businessName: string;
  ruc: string | null;
  address: string | null;
  phone: string | null;
  title: string;
  reason: string;
  occurredAt: string;
  registerName: string | null;
  sellerName: string | null;
  counterparty: { label: string; name: string } | null;
  note: string | null;
  amount: string;
  /** Loans and repayments: whoever receives the money signs. */
  signature: { label: string; name: string } | null;
}

export function buildCashVoucherData(
  movement: Pick<
    LocalCashMovement,
    "direction" | "reason" | "amount" | "counterparty" | "note" | "occurredAt" | "sellerName"
  >,
  context: TicketContext & { registerName?: string | null },
): CashVoucherData {
  const { settings } = context;
  const counterparty = movement.counterparty ?? null;
  const sellerName = movement.sellerName ?? null;
  const signature =
    movement.reason === "loan"
      ? { label: "Recibí conforme", name: counterparty ?? "" }
      : movement.reason === "loan_repayment"
        ? { label: "Recibí conforme", name: sellerName ?? "" }
        : null;

  return {
    width: settings.ticketWidth,
    logoDataUrl: settings.hasLogo ? (context.logoDataUrl ?? null) : null,
    businessName: settings.businessName,
    ruc: settings.ruc,
    address: context.store?.address ?? settings.address,
    phone: context.store?.phone ?? settings.phone,
    title: movement.direction === "in" ? "INGRESO DE CAJA" : "SALIDA DE CAJA",
    reason: CASH_MOVEMENT_REASON_LABELS[movement.reason],
    occurredAt: formatLimaDateTime(movement.occurredAt),
    registerName: context.registerName ?? null,
    sellerName,
    counterparty:
      counterparty && needsCounterparty(movement.reason)
        ? { label: movement.reason === "loan" ? "Prestado a" : "Devuelve", name: counterparty }
        : null,
    note: movement.note ?? null,
    amount: formatPEN(movement.amount),
    signature,
  };
}
