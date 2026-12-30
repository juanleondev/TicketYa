import { env } from "cloudflare:workers";
import { createDb } from "@ticketya/db";
import type {
  CashMovementInput,
  CashMovementResponse,
  CashMovementsResponse,
  CashSummaryResponse,
  PaymentMethodsResponse,
  PosBootstrapResponse,
  PosCashMovementsResponse,
  PosSaleNotesResponse,
  RegisterResponse,
  SaleNoteInput,
  SellerResponse,
} from "@ticketya/shared";
import { newId } from "@ticketya/shared";
import { describe, expect, it } from "vitest";
import { CASH_MOVEMENT_REJECTION, pushCashMovements } from "../src/services/cash-movements";
import { activateDevice, createOnboardedOwner, deviceFetch } from "./helpers";

const db = createDb(env.DB);

/** Onboarded tenant with an activated "Caja 1" (NV01), a seller and its payment methods. */
async function setup() {
  const owner = await createOnboardedOwner();
  const { client, tenantId, onboarding } = owner;
  const token = await activateDevice(client, onboarding.registerId);
  const { seller } = await client.json<SellerResponse>(
    "/v1/admin/sellers",
    { method: "POST", json: { name: "Rosa", pin: "1234" } },
    201,
  );
  const { paymentMethods } = await client.json<PaymentMethodsResponse>("/v1/admin/payment-methods");
  const cash = paymentMethods.find((m) => m.kind === "cash");
  const yape = paymentMethods.find((m) => m.name === "Yape");
  if (!cash || !yape) throw new Error("Missing payment methods");

  const device = { registerId: onboarding.registerId, storeId: onboarding.storeId };
  const build = (overrides: Partial<CashMovementInput> = {}): CashMovementInput => ({
    id: newId(),
    ...device,
    userId: seller.id,
    direction: "out",
    reason: "expense",
    amount: 1000,
    note: "Bolsas",
    occurredAt: "2026-12-03T09:00:00-05:00",
    ...overrides,
  });
  const loan = (amount: number, overrides: Partial<CashMovementInput> = {}) =>
    build({ reason: "loan", amount, counterparty: "Juan", note: null, ...overrides });
  const repayment = (loanId: string, amount: number, overrides: Partial<CashMovementInput> = {}) =>
    build({
      direction: "in",
      reason: "loan_repayment",
      amount,
      counterparty: "Juan",
      relatedMovementId: loanId,
      note: null,
      ...overrides,
    });
  const push = async (cashMovements: CashMovementInput[], deviceToken = token) => {
    const response = await deviceFetch(deviceToken, "/v1/pos/cash-movements", {
      method: "POST",
      json: { cashMovements },
    });
    expect(response.status).toBe(200);
    return response.json<PosCashMovementsResponse>();
  };
  const note = (number: number, payments: SaleNoteInput["payments"], issuedAt: string): SaleNoteInput => {
    const total = payments.reduce((sum, p) => sum + p.amount, 0);
    return {
      id: newId(),
      ...device,
      series: "NV01",
      number,
      sellerId: seller.id,
      items: [{ id: newId(), productId: null, description: "Hinge", quantity: 1, unitPrice: total, discount: 0 }],
      payments,
      discount: 0,
      issuedAt,
    };
  };
  const pushNotes = async (saleNotes: SaleNoteInput[]) => {
    const response = await deviceFetch(token, "/v1/pos/sale-notes", { method: "POST", json: { saleNotes } });
    expect((await response.json<PosSaleNotesResponse>()).rejected).toEqual([]);
  };
  return { ...owner, tenantId, token, seller, cash, yape, device, build, loan, repayment, push, note, pushNotes };
}

const countRows = async (sql: string, ...params: string[]) =>
  (
    await env.DB.prepare(sql)
      .bind(...params)
      .first<{ n: number }>()
  )?.n;

describe("POST /api/v1/pos/cash-movements", () => {
  it("stores movements with a recorded event and accepts retries of the same batch", async () => {
    const { push, build, loan } = await setup();
    const expense = build();
    const lent = loan(5000);

    expect(await push([expense, lent])).toEqual({ accepted: [expense.id, lent.id], rejected: [] });
    expect(await push([expense, lent])).toEqual({ accepted: [expense.id, lent.id], rejected: [] });

    expect(await countRows("SELECT count(*) AS n FROM cash_movement WHERE id IN (?, ?)", expense.id, lent.id)).toBe(2);
    expect(
      await countRows(
        "SELECT count(*) AS n FROM domain_event WHERE aggregate_id = ? AND type = 'cash_movement.recorded'",
        lent.id,
      ),
    ).toBe(1);
    const stored = await env.DB.prepare("SELECT amount, status, counterparty, note FROM cash_movement WHERE id = ?")
      .bind(lent.id)
      .first();
    expect(stored).toEqual({ amount: 5000, status: "active", counterparty: "Juan", note: null });
  });

  it("rejects a known id carrying different data", async () => {
    const { push, build } = await setup();
    const expense = build();
    await push([expense]);
    const changed = { ...expense, amount: 9999 };
    expect(await push([changed])).toEqual({
      accepted: [],
      rejected: [{ id: expense.id, reason: CASH_MOVEMENT_REJECTION.duplicateId }],
    });
  });

  it("rejects movements of another register and sellers of another tenant", async () => {
    const { client, onboarding, push, build } = await setup();
    const other = await setup();
    const { register } = await client.json<RegisterResponse>(
      "/v1/admin/registers",
      { method: "POST", json: { storeId: onboarding.storeId, name: "Caja 2", series: "NV02" } },
      201,
    );

    const otherRegister = build({ registerId: register.id });
    const otherStore = build({ storeId: other.onboarding.storeId });
    const foreignSeller = build({ userId: other.seller.id });
    expect(await push([otherRegister, otherStore, foreignSeller])).toEqual({
      accepted: [],
      rejected: [
        { id: otherRegister.id, reason: CASH_MOVEMENT_REJECTION.wrongRegister },
        { id: otherStore.id, reason: CASH_MOVEMENT_REJECTION.wrongRegister },
        { id: foreignSeller.id, reason: CASH_MOVEMENT_REJECTION.unknownSeller },
      ],
    });
  });

  it("validates the body with the shared schema", async () => {
    const { token, build } = await setup();
    const response = await deviceFetch(token, "/v1/pos/cash-movements", {
      method: "POST",
      json: { cashMovements: [build({ direction: "in", reason: "loan" })] },
    });
    expect(response.status).toBe(400);
    expect((await deviceFetch("not-a-token", "/v1/pos/cash-movements", { method: "POST", json: {} })).status).toBe(401);
  });

  it("accepts partial repayments and rejects one over what is still owed", async () => {
    const { push, loan, repayment } = await setup();
    const lent = loan(5000);
    await push([lent]);

    const first = repayment(lent.id, 2000);
    expect(await push([first])).toEqual({ accepted: [first.id], rejected: [] });
    const tooMuch = repayment(lent.id, 3001);
    const rest = repayment(lent.id, 3000);
    expect(await push([tooMuch, rest])).toEqual({
      accepted: [rest.id],
      rejected: [{ id: tooMuch.id, reason: CASH_MOVEMENT_REJECTION.overRepayment }],
    });
    // Retrying an accepted repayment is not counted twice.
    expect(await push([first, rest])).toEqual({ accepted: [first.id, rest.id], rejected: [] });
  });

  it("counts repayments earlier in the same batch, including a loan pushed with them", async () => {
    const { push, loan, repayment } = await setup();
    const lent = loan(5000);
    const a = repayment(lent.id, 3000);
    const b = repayment(lent.id, 3000);
    const c = repayment(lent.id, 2000);
    expect(await push([lent, a, b, c])).toEqual({
      accepted: [lent.id, a.id, c.id],
      rejected: [{ id: b.id, reason: CASH_MOVEMENT_REJECTION.overRepayment }],
    });
  });

  it("treats a repeated id in one batch as a retry, not a second repayment", async () => {
    const { push, loan, repayment } = await setup();
    const lent = loan(5000);
    const full = repayment(lent.id, 5000);
    expect(await push([lent, full, full])).toEqual({ accepted: [lent.id, full.id, full.id], rejected: [] });
    expect(await countRows("SELECT count(*) AS n FROM cash_movement WHERE related_movement_id = ?", lent.id)).toBe(1);
  });

  it("rejects repayments of missing, voided, non-loan or other-store movements", async () => {
    const { client, tenantId, onboarding, push, build, loan, repayment } = await setup();
    const expense = build();
    const voidedLoan = loan(1000);
    await push([expense, voidedLoan]);
    await client.json<CashMovementResponse>(`/v1/admin/cash-movements/${voidedLoan.id}/void`, {
      method: "POST",
      json: { reason: "Error de registro" },
    });

    // A loan of another store of the same tenant.
    const storeId = `store_${crypto.randomUUID()}`;
    const registerId = `reg_${crypto.randomUUID()}`;
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO store (id, tenant_id, name, created_at, updated_at) VALUES (?, ?, 'Sur', ?, ?)").bind(
        storeId,
        tenantId,
        now,
        now,
      ),
      env.DB.prepare(
        "INSERT INTO register (id, tenant_id, store_id, name, series, created_at, updated_at) VALUES (?, ?, ?, 'Caja Sur', 'NV09', ?, ?)",
      ).bind(registerId, tenantId, storeId, now, now),
    ]);
    const otherStoreLoan = loan(1000, { storeId, registerId });
    expect((await pushCashMovements(db, tenantId, [otherStoreLoan], { storeId, registerId })).accepted).toEqual([
      otherStoreLoan.id,
    ]);
    expect(onboarding.storeId).not.toBe(storeId);

    const missing = repayment(newId(), 500);
    const ofVoided = repayment(voidedLoan.id, 500);
    const ofExpense = repayment(expense.id, 500);
    const ofOtherStore = repayment(otherStoreLoan.id, 500);
    const result = await push([missing, ofVoided, ofExpense, ofOtherStore]);
    expect(result.accepted).toEqual([]);
    expect(result.rejected).toEqual(
      [missing, ofVoided, ofExpense, ofOtherStore].map((m) => ({
        id: m.id,
        reason: CASH_MOVEMENT_REJECTION.loanNotFound,
      })),
    );
  });
});

describe("GET /api/v1/pos/bootstrap openLoans", () => {
  it("lists the store's loans that still owe money, with what is outstanding", async () => {
    const { token, push, loan, repayment, seller, onboarding } = await setup();
    const paid = loan(1000, { counterparty: "Ana" });
    const partial = loan(5000, { occurredAt: "2026-12-03T10:00:00-05:00", note: "Para el taxi" });
    await push([paid, repayment(paid.id, 1000, { counterparty: "Ana" }), partial, repayment(partial.id, 1500)]);

    const bootstrap = await (await deviceFetch(token, "/v1/pos/bootstrap")).json<PosBootstrapResponse>();
    expect(bootstrap.openLoans).toEqual([
      {
        id: partial.id,
        registerId: onboarding.registerId,
        registerName: "Caja 1",
        userId: seller.id,
        userName: "Rosa",
        counterparty: "Juan",
        amount: 5000,
        outstanding: 3500,
        note: "Para el taxi",
        occurredAt: "2026-12-03T15:00:00.000Z",
      },
    ]);
  });
});

describe("admin cash movements", () => {
  it("lists with filters and computes the outstanding amount of loans", async () => {
    const { client, push, build, loan, repayment, seller } = await setup();
    const expense = build({ occurredAt: "2026-12-02T18:00:00-05:00" });
    const lent = loan(4000);
    const back = repayment(lent.id, 1000);
    const float = build({ direction: "in", reason: "float", amount: 2000, note: null });
    await push([expense, lent, back, float]);

    const all = await client.json<CashMovementsResponse>("/v1/admin/cash-movements");
    expect(all.total).toBe(4);
    const lentRow = all.cashMovements.find((m) => m.id === lent.id);
    expect(lentRow).toMatchObject({ outstanding: 3000, userName: "Rosa", registerName: "Caja 1", status: "active" });
    expect(all.cashMovements.find((m) => m.id === back.id)).toMatchObject({
      outstanding: null,
      relatedMovementId: lent.id,
    });

    const yesterday = await client.json<CashMovementsResponse>(
      "/v1/admin/cash-movements?from=2026-12-02&to=2026-12-02",
    );
    expect(yesterday.cashMovements.map((m) => m.id)).toEqual([expense.id]);
    const ins = await client.json<CashMovementsResponse>("/v1/admin/cash-movements?direction=in");
    expect(ins.cashMovements.map((m) => m.id).sort()).toEqual([back.id, float.id].sort());
    const open = await client.json<CashMovementsResponse>(
      `/v1/admin/cash-movements?openLoans=true&userId=${seller.id}`,
    );
    expect(open.cashMovements.map((m) => m.id)).toEqual([lent.id]);
    expect((await client.fetch("/v1/admin/cash-movements?reason=nope")).status).toBe(400);
  });

  it("voids once, and refuses to void a loan with active repayments", async () => {
    const { client, push, loan, repayment } = await setup();
    const lent = loan(4000);
    const back = repayment(lent.id, 1000);
    await push([lent, back]);

    const blocked = await client.fetch(`/v1/admin/cash-movements/${lent.id}/void`, {
      method: "POST",
      json: { reason: "Error" },
    });
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toEqual({ error: "Primero anula las devoluciones de este préstamo." });

    const voidedBack = await client.json<CashMovementResponse>(`/v1/admin/cash-movements/${back.id}/void`, {
      method: "POST",
      json: { reason: "Monto equivocado" },
    });
    expect(voidedBack.cashMovement).toMatchObject({
      status: "voided",
      voidReason: "Monto equivocado",
      voidedByName: "Owner",
    });
    const voidedLoan = await client.json<CashMovementResponse>(`/v1/admin/cash-movements/${lent.id}/void`, {
      method: "POST",
      json: { reason: "Préstamo duplicado" },
    });
    expect(voidedLoan.cashMovement).toMatchObject({ status: "voided", outstanding: 0 });

    const again = await client.fetch(`/v1/admin/cash-movements/${lent.id}/void`, {
      method: "POST",
      json: { reason: "Otra vez" },
    });
    expect(again.status).toBe(409);
    expect(
      (await client.fetch(`/v1/admin/cash-movements/${newId()}/void`, { method: "POST", json: { reason: "Nada" } }))
        .status,
    ).toBe(404);
    expect(
      (await client.fetch(`/v1/admin/cash-movements/${back.id}/void`, { method: "POST", json: { reason: "x" } }))
        .status,
    ).toBe(400);

    expect(
      await countRows(
        "SELECT count(*) AS n FROM domain_event WHERE aggregate_id = ? AND type = 'cash_movement.voided'",
        lent.id,
      ),
    ).toBe(1);
    expect(
      await countRows(
        "SELECT count(*) AS n FROM audit_log WHERE entity = 'cash_movement' AND entity_id = ? AND action = 'void'",
        back.id,
      ),
    ).toBe(1);
  });

  it("keeps movements private to the tenant", async () => {
    const a = await setup();
    const b = await setup();
    const expense = a.build();
    await a.push([expense]);
    expect((await b.client.json<CashMovementsResponse>("/v1/admin/cash-movements")).total).toBe(0);
    const response = await b.client.fetch(`/v1/admin/cash-movements/${expense.id}/void`, {
      method: "POST",
      json: { reason: "Ajeno" },
    });
    expect(response.status).toBe(404);
  });

  it("summarizes expected cash per register and Lima day without voided notes or movements", async () => {
    const { client, onboarding, cash, yape, note, pushNotes, push, build, loan, repayment } = await setup();
    const sold = note(1, [{ id: newId(), paymentMethodId: cash.id, amount: 10_000 }], "2026-12-03T09:00:00-05:00");
    const mixed = note(
      2,
      [
        { id: newId(), paymentMethodId: cash.id, amount: 2_000 },
        { id: newId(), paymentMethodId: yape.id, amount: 3_000, reference: "OP-1" },
      ],
      "2026-12-03T23:59:00-05:00",
    );
    const voidedNote = note(
      3,
      [{ id: newId(), paymentMethodId: cash.id, amount: 50_000 }],
      "2026-12-03T12:00:00-05:00",
    );
    // 00:30 in Lima on Dec 4 is still Dec 4 05:30 UTC: a different Lima day.
    const nextDay = note(4, [{ id: newId(), paymentMethodId: cash.id, amount: 700 }], "2026-12-04T00:30:00-05:00");
    await pushNotes([sold, mixed, voidedNote, nextDay]);
    await client.json(`/v1/admin/sale-notes/${voidedNote.id}/void`, { method: "POST", json: { reason: "Anulada" } });

    const float = build({ direction: "in", reason: "float", amount: 20_000, note: null });
    const expense = build({ amount: 1_500 });
    const voidedExpense = build({ amount: 99_000 });
    const lent = loan(5_000);
    const back = repayment(lent.id, 1_000);
    await push([float, expense, voidedExpense, lent, back]);
    await client.json(`/v1/admin/cash-movements/${voidedExpense.id}/void`, {
      method: "POST",
      json: { reason: "Doble registro" },
    });

    const { rows } = await client.json<CashSummaryResponse>(
      "/v1/admin/cash-movements/summary?from=2026-12-03&to=2026-12-04",
    );
    expect(rows).toEqual([
      {
        storeId: onboarding.storeId,
        storeName: "Tienda principal",
        registerId: onboarding.registerId,
        registerName: "Caja 1",
        series: "NV01",
        date: "2026-12-04",
        cashSales: 700,
        cashIn: 0,
        cashOut: 0,
        expected: 700,
        openLoansCount: 0,
        openLoansAmount: 0,
      },
      {
        storeId: onboarding.storeId,
        storeName: "Tienda principal",
        registerId: onboarding.registerId,
        registerName: "Caja 1",
        series: "NV01",
        date: "2026-12-03",
        cashSales: 12_000,
        cashIn: 21_000,
        cashOut: 6_500,
        expected: 26_500,
        openLoansCount: 1,
        openLoansAmount: 4_000,
      },
    ]);

    const oneDay = await client.json<CashSummaryResponse>(
      `/v1/admin/cash-movements/summary?from=2026-12-04&to=2026-12-04&registerId=${onboarding.registerId}`,
    );
    expect(oneDay.rows.map((r) => r.date)).toEqual(["2026-12-04"]);
    expect((await client.fetch("/v1/admin/cash-movements/summary?from=2026-12-04")).status).toBe(400);
  });
});
