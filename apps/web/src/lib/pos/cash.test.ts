import { formatPEN, type PosOpenLoan, type TicketSettings } from "@ticketya/shared";
import { describe, expect, it } from "vitest";
import type { LocalCashMovement } from "../local-db";
import {
  buildCashVoucherData,
  type CashMovementForm,
  checkCashMovementForm,
  type OpenLoanView,
  openLoansView,
  summarizeCashDay,
} from "./cash";

const REGISTER = "register-a";
const LOAN_ID = "0190a1b2-0000-7000-8000-0000000000a1";
const SERVER_LOAN_ID = "0190a1b2-0000-7000-8000-0000000000b1";

function movement(overrides: Partial<LocalCashMovement> = {}): LocalCashMovement {
  return {
    id: "0190a1b2-0000-7000-8000-000000000001",
    storeId: "store-1",
    registerId: REGISTER,
    userId: "user-1",
    direction: "out",
    reason: "expense",
    amount: 1000,
    counterparty: null,
    note: null,
    relatedMovementId: null,
    // 10:00 in Lima.
    occurredAt: "2026-12-03T15:00:00.000Z",
    syncStatus: "pending",
    ...overrides,
  };
}

const loan = (overrides: Partial<LocalCashMovement> = {}) =>
  movement({ id: LOAN_ID, reason: "loan", amount: 10000, counterparty: "Carlos", sellerName: "Rosa", ...overrides });

const repayment = (id: string, amount: number, overrides: Partial<LocalCashMovement> = {}) =>
  movement({
    id,
    direction: "in",
    reason: "loan_repayment",
    amount,
    counterparty: "Carlos",
    relatedMovementId: LOAN_ID,
    ...overrides,
  });

describe("summarizeCashDay", () => {
  const paymentMethods = [
    { id: "cash", kind: "cash" as const },
    { id: "yape", kind: "wallet" as const },
  ];
  const note = (issuedAt: string, payments: Array<[string, number]>, overrides = {}) => ({
    registerId: REGISTER,
    issuedAt,
    syncStatus: "synced" as const,
    payments: payments.map(([paymentMethodId, amount], i) => ({ id: `p${i}`, paymentMethodId, amount })),
    ...overrides,
  });

  it("adds cash sales and ingresos and subtracts salidas of the Lima day", () => {
    const summary = summarizeCashDay({
      day: "2026-12-03",
      registerId: REGISTER,
      paymentMethods,
      saleNotes: [
        note("2026-12-03T15:00:00.000Z", [
          ["cash", 1000],
          ["yape", 2500],
        ]),
        note("2026-12-03T20:00:00.000Z", [["cash", 4050]], { syncStatus: "pending" }),
      ],
      movements: [
        movement({ direction: "in", reason: "float", amount: 20000 }),
        movement({ amount: 5000 }),
        loan({ amount: 3000, syncStatus: "synced" }),
      ],
    });
    expect(summary).toEqual({ cashSales: 5050, cashIn: 20000, cashOut: 8000, expected: 17050 });
  });

  it("uses Lima days, not UTC days", () => {
    // 23:30 in Lima on Dec 3 is already Dec 4 in UTC; 00:30 UTC on Dec 3 is still Dec 2 in Lima.
    const summary = summarizeCashDay({
      day: "2026-12-03",
      registerId: REGISTER,
      paymentMethods,
      saleNotes: [note("2026-12-04T04:30:00.000Z", [["cash", 700]]), note("2026-12-03T00:30:00.000Z", [["cash", 900]])],
      movements: [movement({ occurredAt: "2026-12-04T04:30:00.000Z", amount: 300 })],
    });
    expect(summary).toEqual({ cashSales: 700, cashIn: 0, cashOut: 300, expected: 400 });
  });

  it("ignores rejected records and other registers", () => {
    const summary = summarizeCashDay({
      day: "2026-12-03",
      registerId: REGISTER,
      paymentMethods,
      saleNotes: [
        note("2026-12-03T15:00:00.000Z", [["cash", 1000]], { syncStatus: "rejected" }),
        note("2026-12-03T15:00:00.000Z", [["cash", 1000]], { registerId: "register-b" }),
      ],
      movements: [movement({ syncStatus: "rejected" }), movement({ registerId: "register-b" })],
    });
    expect(summary).toEqual({ cashSales: 0, cashIn: 0, cashOut: 0, expected: 0 });
  });

  it("can be negative when more cash went out than came in", () => {
    const summary = summarizeCashDay({
      day: "2026-12-03",
      registerId: REGISTER,
      paymentMethods,
      saleNotes: [],
      movements: [movement({ amount: 2500 })],
    });
    expect(summary.expected).toBe(-2500);
  });
});

describe("openLoansView", () => {
  const bootstrapAt = "2026-12-03T16:00:00.000Z";
  const serverLoan: PosOpenLoan = {
    id: SERVER_LOAN_ID,
    registerId: "register-b",
    registerName: "Caja 2",
    userId: "user-2",
    userName: "Luis",
    counterparty: "Marta",
    amount: 5000,
    outstanding: 3000,
    note: null,
    occurredAt: "2026-12-02T15:00:00.000Z",
  };

  it("adds loans this device has not synced yet, minus their local repayments", () => {
    const view = openLoansView({
      serverLoans: [serverLoan],
      bootstrapAt,
      registerId: REGISTER,
      movements: [
        loan(),
        repayment("r1", 2500),
        repayment("r2", 1500, { syncStatus: "synced", syncedAt: bootstrapAt }),
      ],
    });
    expect(view.map((open) => [open.id, open.outstanding, open.local])).toEqual([
      [SERVER_LOAN_ID, 3000, false],
      [LOAN_ID, 6000, true],
    ]);
    expect(view[1]).toMatchObject({ counterparty: "Carlos", userName: "Rosa", registerName: null });
  });

  it("subtracts only the repayments the bootstrap does not include yet", () => {
    const repaymentOf = (id: string, amount: number, overrides: Partial<LocalCashMovement>) =>
      repayment(id, amount, { relatedMovementId: SERVER_LOAN_ID, counterparty: "Marta", ...overrides });
    const view = openLoansView({
      serverLoans: [serverLoan],
      bootstrapAt,
      registerId: REGISTER,
      movements: [
        // Already counted in `outstanding: 3000`.
        repaymentOf("r1", 2000, { syncStatus: "synced", syncedAt: "2026-12-03T15:30:00.000Z" }),
        repaymentOf("r2", 500, { syncStatus: "synced", syncedAt: "2026-12-03T17:00:00.000Z" }),
        repaymentOf("r3", 1000, { syncStatus: "pending" }),
        repaymentOf("r4", 3000, { syncStatus: "rejected", rejectReason: "La devolución supera lo que se debe." }),
      ],
    });
    expect(view).toHaveLength(1);
    expect(view[0]?.outstanding).toBe(1500);
  });

  it("drops loans fully paid back and synced loans the bootstrap no longer lists", () => {
    const view = openLoansView({
      serverLoans: [serverLoan],
      bootstrapAt,
      registerId: REGISTER,
      movements: [
        loan({ syncStatus: "synced", syncedAt: "2026-12-03T15:30:00.000Z" }),
        repayment("r1", 3000, { relatedMovementId: SERVER_LOAN_ID }),
      ],
    });
    expect(view).toEqual([]);
  });

  it("keeps a synced loan open while the bootstrap is older than its sync", () => {
    const view = openLoansView({
      serverLoans: [],
      bootstrapAt,
      registerId: REGISTER,
      movements: [loan({ syncStatus: "synced", syncedAt: "2026-12-03T16:00:01.000Z" })],
    });
    expect(view.map((open) => open.outstanding)).toEqual([10000]);
    expect(
      openLoansView({ serverLoans: [], bootstrapAt: undefined, registerId: REGISTER, movements: [loan()] }),
    ).toHaveLength(1);
  });

  it("ignores rejected loans and loans of another register", () => {
    const view = openLoansView({
      serverLoans: [],
      bootstrapAt,
      registerId: REGISTER,
      movements: [loan({ syncStatus: "rejected" }), loan({ id: "other", registerId: "register-b" })],
    });
    expect(view).toEqual([]);
  });
});

describe("checkCashMovementForm", () => {
  const form = (overrides: Partial<CashMovementForm> = {}): CashMovementForm => ({
    direction: "out",
    reason: "loan",
    amount: "100",
    counterparty: " Carlos ",
    note: " devuelve el viernes ",
    loanId: null,
    ...overrides,
  });
  const openLoan: OpenLoanView = {
    id: LOAN_ID,
    counterparty: "Carlos",
    amount: 10000,
    outstanding: 4000,
    note: null,
    occurredAt: "2026-12-03T15:00:00.000Z",
    registerName: null,
    userName: "Rosa",
    local: true,
  };

  it("builds a loan with its counterparty", () => {
    expect(checkCashMovementForm(form(), [])).toEqual({
      ok: true,
      amount: 10000,
      counterparty: "Carlos",
      note: "devuelve el viernes",
      relatedMovementId: null,
    });
  });

  it("drops the counterparty of reasons that do not use it", () => {
    const check = checkCashMovementForm(form({ reason: "expense", note: "" }), []);
    expect(check).toMatchObject({ ok: true, counterparty: null, note: null });
  });

  it("asks for an amount above zero and for the person of a loan", () => {
    expect(checkCashMovementForm(form({ amount: "0" }), [])).toEqual({
      ok: false,
      error: "Ingresa un monto mayor a cero.",
    });
    expect(checkCashMovementForm(form({ amount: "abc" }), [])).toMatchObject({ ok: false });
    expect(checkCashMovementForm(form({ counterparty: "  " }), [])).toEqual({
      ok: false,
      error: "Indica el nombre de la persona.",
    });
  });

  it("links a repayment to an open loan and never above what it owes", () => {
    const repay = (amount: string, loanId: string | null = LOAN_ID) =>
      checkCashMovementForm(form({ direction: "in", reason: "loan_repayment", amount, loanId }), [openLoan]);
    expect(repay("40.00")).toMatchObject({ ok: true, amount: 4000, relatedMovementId: LOAN_ID });
    expect(repay("40.10")).toEqual({ ok: false, error: `La devolución supera lo que se debe (${formatPEN(4000)}).` });
    expect(repay("10", null)).toEqual({ ok: false, error: "Elige el préstamo que se devuelve." });
    expect(repay("10", "gone")).toEqual({ ok: false, error: "Ese préstamo ya no tiene saldo por cobrar." });
  });
});

describe("buildCashVoucherData", () => {
  const settings: TicketSettings = {
    businessName: "Ferretería Rosa",
    ruc: "20123456789",
    address: null,
    phone: null,
    ticketWidth: "58",
    ticketFooter: null,
    hasLogo: false,
    logoVersion: null,
  };

  it("adds a signature line for whoever receives the money", () => {
    const loanVoucher = buildCashVoucherData(loan(), {
      settings,
      store: { address: "Av. Lima 1", phone: null },
      registerName: "Caja 1",
    });
    expect(loanVoucher).toMatchObject({
      title: "SALIDA DE CAJA",
      reason: "Préstamo",
      occurredAt: "03/12/2026 10:00",
      address: "Av. Lima 1",
      registerName: "Caja 1",
      sellerName: "Rosa",
      counterparty: { label: "Prestado a", name: "Carlos" },
      // es-PE separates "S/" with a no-break space.
      amount: formatPEN(10000),
      signature: { label: "Recibí conforme", name: "Carlos" },
    });

    const repaymentVoucher = buildCashVoucherData(repayment("r1", 2500, { sellerName: "Rosa" }), { settings });
    expect(repaymentVoucher).toMatchObject({
      title: "INGRESO DE CAJA",
      counterparty: { label: "Devuelve", name: "Carlos" },
      signature: { label: "Recibí conforme", name: "Rosa" },
    });
  });

  it("has no signature for other reasons", () => {
    const voucher = buildCashVoucherData(movement({ note: "Movilidad" }), { settings });
    expect(voucher).toMatchObject({ reason: "Gasto", note: "Movilidad", counterparty: null, signature: null });
  });
});
