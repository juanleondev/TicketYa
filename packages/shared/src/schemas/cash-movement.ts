/**
 * Cash movements: money put into (`in`) or taken out of (`out`) a register's
 * drawer outside of sales, e.g. a loan to a coworker or change from the bank.
 * Created offline on the device like sale notes. See docs/mvp-contract.md.
 */
import { z } from "zod";
import { centsSchema, isoDateTimeSchema, limaDateSchema, pageInfoSchema, pageQuerySchema } from "./common";
import { syncPushResponseSchema } from "./sync";

export const cashMovementDirectionSchema = z.enum(["in", "out"]);
export type CashMovementDirection = z.infer<typeof cashMovementDirectionSchema>;

export const CASH_OUT_REASONS = ["loan", "expense", "withdrawal", "other_out"] as const;
export const CASH_IN_REASONS = ["float", "loan_repayment", "other_in"] as const;

/** `loan_repayment` points to its `loan` through `relatedMovementId`. */
export const cashMovementReasonSchema = z.enum([...CASH_OUT_REASONS, ...CASH_IN_REASONS]);
export type CashMovementReason = z.infer<typeof cashMovementReasonSchema>;

export const CASH_MOVEMENT_REASONS: Record<CashMovementDirection, readonly CashMovementReason[]> = {
  out: CASH_OUT_REASONS,
  in: CASH_IN_REASONS,
};

/** Movements are never edited: an admin voids a wrong one. */
export const cashMovementStatusSchema = z.enum(["active", "voided"]);
export type CashMovementStatus = z.infer<typeof cashMovementStatusSchema>;

/** Optional free text: trimmed, `""` becomes null. */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => (value === "" ? null : value))
    .nullish();

export const cashMovementInputSchema = z
  .object({
    /** UUIDv7 generated on the device, so retries never duplicate. */
    id: z.uuid(),
    storeId: z.string().min(1),
    registerId: z.string().min(1),
    /** Seller who unlocked the POS with their PIN. */
    userId: z.string().min(1),
    direction: cashMovementDirectionSchema,
    reason: cashMovementReasonSchema,
    /** Always positive; `direction` gives the sign. */
    amount: centsSchema.positive(),
    /** Who got the loan or who paid it back. Required for `loan` and `loan_repayment`. */
    counterparty: optionalText(120),
    note: optionalText(200),
    /** The `loan` a `loan_repayment` pays back (partially or fully); null for other reasons. */
    relatedMovementId: z.uuid().nullish(),
    /** Device clock when the movement was recorded. */
    occurredAt: isoDateTimeSchema,
  })
  .superRefine((movement, ctx) => {
    if (!CASH_MOVEMENT_REASONS[movement.direction].includes(movement.reason)) {
      ctx.addIssue({
        code: "custom",
        message: `Reason "${movement.reason}" does not match direction "${movement.direction}"`,
        path: ["reason"],
      });
    }
    if ((movement.reason === "loan" || movement.reason === "loan_repayment") && !movement.counterparty) {
      ctx.addIssue({ code: "custom", message: "Loans and repayments need a counterparty", path: ["counterparty"] });
    }
    if (movement.reason === "loan_repayment") {
      if (!movement.relatedMovementId) {
        ctx.addIssue({ code: "custom", message: "A repayment must point to its loan", path: ["relatedMovementId"] });
      } else if (movement.relatedMovementId === movement.id) {
        ctx.addIssue({ code: "custom", message: "A movement cannot repay itself", path: ["relatedMovementId"] });
      }
    } else if (movement.relatedMovementId) {
      ctx.addIssue({
        code: "custom",
        message: "Only repayments point to another movement",
        path: ["relatedMovementId"],
      });
    }
  });
export type CashMovementInput = z.infer<typeof cashMovementInputSchema>;

// ---------------------------------------------------------------------------
// POS

export const posCashMovementsRequestSchema = z.object({
  // Kept under D1's 100 bound-parameter limit for the `IN (...)` lookups, like sale notes.
  cashMovements: z.array(cashMovementInputSchema).max(50),
});
export type PosCashMovementsRequest = z.infer<typeof posCashMovementsRequestSchema>;

/** Includes movements that were already stored, so retries are safe. */
export const posCashMovementsResponseSchema = syncPushResponseSchema;
export type PosCashMovementsResponse = z.infer<typeof posCashMovementsResponseSchema>;

/** Active loan of the device's store with something still to pay back (bootstrap `openLoans`). */
export const posOpenLoanSchema = z.object({
  id: z.string(),
  registerId: z.string(),
  registerName: z.string(),
  userId: z.string(),
  userName: z.string(),
  counterparty: z.string(),
  amount: centsSchema,
  /** `amount` minus the active repayments stored on the server. */
  outstanding: centsSchema,
  note: z.string().nullable(),
  occurredAt: isoDateTimeSchema,
});
export type PosOpenLoan = z.infer<typeof posOpenLoanSchema>;

// ---------------------------------------------------------------------------
// Admin

const fromToRefinement = {
  check: (value: { from?: string; to?: string }) => !value.from || !value.to || value.from <= value.to,
  params: { message: "`from` must be on or before `to`", path: ["to"] },
};

export const cashMovementsQuerySchema = pageQuerySchema
  .extend({
    /** Lima days, inclusive; filter on `occurredAt`. */
    from: limaDateSchema.optional(),
    to: limaDateSchema.optional(),
    storeId: z.string().min(1).optional(),
    registerId: z.string().min(1).optional(),
    userId: z.string().min(1).optional(),
    direction: cashMovementDirectionSchema.optional(),
    reason: cashMovementReasonSchema.optional(),
    status: cashMovementStatusSchema.optional(),
    /** `true`: only active loans with something still to pay back. */
    openLoans: z.stringbool().optional(),
  })
  .refine(fromToRefinement.check, fromToRefinement.params);
export type CashMovementsQuery = z.infer<typeof cashMovementsQuerySchema>;

export const cashMovementSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  /** Ends in " (desactivada)" if the store is: its name may be in use again. */
  storeName: z.string(),
  registerId: z.string(),
  registerName: z.string(),
  userId: z.string(),
  userName: z.string(),
  direction: cashMovementDirectionSchema,
  reason: cashMovementReasonSchema,
  amount: centsSchema,
  counterparty: z.string().nullable(),
  note: z.string().nullable(),
  relatedMovementId: z.string().nullable(),
  status: cashMovementStatusSchema,
  /** Loans only: `amount` minus active repayments (0 once voided); null for other reasons. */
  outstanding: centsSchema.nullable(),
  occurredAt: isoDateTimeSchema,
  receivedAt: isoDateTimeSchema,
  voidedAt: isoDateTimeSchema.nullable(),
  voidedByName: z.string().nullable(),
  voidReason: z.string().nullable(),
});
export type CashMovement = z.infer<typeof cashMovementSchema>;

/** Newest `occurredAt` first. */
export const cashMovementsResponseSchema = pageInfoSchema.extend({ cashMovements: z.array(cashMovementSchema) });
export type CashMovementsResponse = z.infer<typeof cashMovementsResponseSchema>;

export const cashMovementResponseSchema = z.object({ cashMovement: cashMovementSchema });
export type CashMovementResponse = z.infer<typeof cashMovementResponseSchema>;

/** 409 if already voided, or if it is a loan with active repayments (void those first). */
export const voidCashMovementRequestSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});
export type VoidCashMovementRequest = z.infer<typeof voidCashMovementRequestSchema>;

export const cashSummaryQuerySchema = z
  .object({
    /** Lima days, inclusive. */
    from: limaDateSchema,
    to: limaDateSchema,
    storeId: z.string().min(1).optional(),
    registerId: z.string().min(1).optional(),
  })
  .refine(fromToRefinement.check, fromToRefinement.params);
export type CashSummaryQuery = z.infer<typeof cashSummaryQuerySchema>;

/** Expected cash of one register on one Lima day. */
export const cashSummaryRowSchema = z.object({
  storeId: z.string(),
  /** Ends in " (desactivada)" if the store is: its name may be in use again. */
  storeName: z.string(),
  registerId: z.string(),
  registerName: z.string(),
  series: z.string(),
  date: limaDateSchema,
  /** Cash payments of issued (not voided) sale notes. */
  cashSales: centsSchema,
  /** Active `in` movements. */
  cashIn: centsSchema,
  /** Active `out` movements. */
  cashOut: centsSchema,
  /** `cashSales + cashIn - cashOut`; negative if more went out than came in. */
  expected: z.number().int(),
  /** Loans made that day from this register that are still not fully paid back. */
  openLoansCount: z.number().int().nonnegative(),
  /** What those loans still owe. */
  openLoansAmount: centsSchema,
});
export type CashSummaryRow = z.infer<typeof cashSummaryRowSchema>;

/** Only registers and days with sales or movements; newest day first, then store and register name. */
export const cashSummaryResponseSchema = z.object({ rows: z.array(cashSummaryRowSchema) });
export type CashSummaryResponse = z.infer<typeof cashSummaryResponseSchema>;
