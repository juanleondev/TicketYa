import Big from "big.js";

/**
 * Exact arithmetic for `numeric` columns, which Postgres returns as strings. Never convert
 * them to `number`. Every operation is exact; round only with the helpers below, which round
 * halves away from zero like Postgres does.
 */
export type Decimal = Big;
export type DecimalInput = Big | string;

// An own constructor, so nobody else's `Big.RM` or `Big.DP` changes ours. Strict: it rejects
// JS numbers, which may already have lost precision.
const Exact = Big();
Exact.strict = true;
Exact.RM = Big.roundHalfUp;
/** Decimals kept by `div`, the only operation that may not be exact. */
Exact.DP = 20;

export const AMOUNT_SCALE = 2;
export const UNIT_PRICE_SCALE = 7;
export const QUANTITY_SCALE = 4;

export function decimal(value: DecimalInput): Decimal {
  return new Exact(value);
}

export function sum(values: readonly DecimalInput[]): Decimal {
  return values.reduce<Decimal>((total, value) => total.plus(decimal(value)), decimal("0"));
}

function fixed(value: DecimalInput, scale: number): string {
  // `-0.00` is not a value anyone wants to store or print.
  const rounded = decimal(value).round(scale);
  return (rounded.eq("0") ? decimal("0") : rounded).toFixed(scale);
}

/** Totals: 2 decimals, for `amount()` columns. */
export const toAmount = (value: DecimalInput) => fixed(value, AMOUNT_SCALE);

/** Unit prices and costs: 7 decimals, for `unitPrice()` columns. */
export const toUnitPrice = (value: DecimalInput) => fixed(value, UNIT_PRICE_SCALE);

/** Quantities: 4 decimals, for `quantity()` columns. */
export const toQuantity = (value: DecimalInput) => fixed(value, QUANTITY_SCALE);

/** Integer céntimos (how TicketYa sends amounts) to an amount: `1250` -> `"12.50"`. */
export function centsToAmount(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new RangeError(`Not an integer amount of céntimos: ${cents}`);
  return toAmount(decimal(String(cents)).div("100"));
}

/** An amount to integer céntimos: `"12.50"` -> `1250`. Rejects amounts with more than 2 decimals. */
export function amountToCents(amount: DecimalInput): number {
  const cents = Number(decimal(amount).times("100").toFixed());
  if (!Number.isSafeInteger(cents)) throw new RangeError(`Not a whole number of céntimos: ${amount}`);
  return cents;
}
