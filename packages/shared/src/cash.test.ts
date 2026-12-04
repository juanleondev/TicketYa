import { describe, expect, it } from "vitest";
import { outstandingAmount } from "./cash";
import { newId } from "./ids";
import { type CashMovementInput, cashMovementInputSchema, cashMovementsQuerySchema } from "./schemas/cash-movement";

function buildMovement(overrides: Partial<CashMovementInput> = {}): CashMovementInput {
  return {
    id: newId(),
    storeId: "store_1",
    registerId: "register_1",
    userId: "user_1",
    direction: "out",
    reason: "loan",
    amount: 5000,
    counterparty: "Rosa",
    occurredAt: "2026-12-03T10:00:00-05:00",
    ...overrides,
  };
}

describe("outstandingAmount", () => {
  it("subtracts partial repayments", () => {
    expect(outstandingAmount(10_000, [])).toBe(10_000);
    expect(outstandingAmount(10_000, [2500, { amount: 2500 }])).toBe(5000);
    expect(outstandingAmount(10_000, [10_000])).toBe(0);
  });

  it("never goes below zero", () => {
    expect(outstandingAmount(1000, [800, 800])).toBe(0);
  });
});

describe("cashMovementInputSchema", () => {
  it("accepts a loan and trims optional text, turning empty text into null", () => {
    const parsed = cashMovementInputSchema.parse(buildMovement({ counterparty: "  Rosa  ", note: "  " }));
    expect(parsed.counterparty).toBe("Rosa");
    expect(parsed.note).toBeNull();
  });

  it("requires the reason to match the direction", () => {
    expect(cashMovementInputSchema.safeParse(buildMovement({ direction: "in", reason: "expense" })).success).toBe(
      false,
    );
    expect(cashMovementInputSchema.safeParse(buildMovement({ direction: "out", reason: "float" })).success).toBe(false);
    expect(
      cashMovementInputSchema.safeParse(buildMovement({ direction: "in", reason: "float", counterparty: null }))
        .success,
    ).toBe(true);
  });

  it("requires a counterparty on loans and repayments", () => {
    expect(cashMovementInputSchema.safeParse(buildMovement({ counterparty: " " })).success).toBe(false);
    expect(
      cashMovementInputSchema.safeParse(
        buildMovement({ direction: "in", reason: "loan_repayment", counterparty: null, relatedMovementId: newId() }),
      ).success,
    ).toBe(false);
  });

  it("requires relatedMovementId only on repayments", () => {
    const repayment = buildMovement({ direction: "in", reason: "loan_repayment" });
    expect(cashMovementInputSchema.safeParse(repayment).success).toBe(false);
    expect(cashMovementInputSchema.safeParse({ ...repayment, relatedMovementId: newId() }).success).toBe(true);
    expect(cashMovementInputSchema.safeParse({ ...repayment, relatedMovementId: repayment.id }).success).toBe(false);
    expect(cashMovementInputSchema.safeParse(buildMovement({ relatedMovementId: newId() })).success).toBe(false);
  });

  it("only takes positive integer céntimos", () => {
    expect(cashMovementInputSchema.safeParse(buildMovement({ amount: 0 })).success).toBe(false);
    expect(cashMovementInputSchema.safeParse(buildMovement({ amount: 10.5 })).success).toBe(false);
  });

  it("limits the note to 200 characters", () => {
    expect(cashMovementInputSchema.safeParse(buildMovement({ note: "x".repeat(201) })).success).toBe(false);
  });
});

describe("cashMovementsQuerySchema", () => {
  it("parses the openLoans flag from the query string", () => {
    expect(cashMovementsQuerySchema.parse({ openLoans: "true" }).openLoans).toBe(true);
    expect(cashMovementsQuerySchema.parse({ openLoans: "false" }).openLoans).toBe(false);
    expect(cashMovementsQuerySchema.safeParse({ from: "2026-12-03", to: "2026-12-01" }).success).toBe(false);
  });
});
