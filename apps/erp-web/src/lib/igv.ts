import { type Decimal, type DecimalInput, decimal, toUnitPrice } from "@ticketya/erp-db/decimal";
import { type Currency, formatUnitPrice } from "./amounts";

/**
 * The API keeps every cost without IGV, for the accounts. Screens show it, and ask for it, with the IGV of its
 * purchase. A rate is a percent, as in the API: `"18.00"`, or `"0"` for what pays none.
 */
const factorOf = (igvRate: string) => decimal(igvRate).div("100").plus("1");

const addIgv = (cost: DecimalInput, igvRate: string): Decimal => decimal(cost).times(factorOf(igvRate));

/**
 * To calculate and to type: 6 decimals. A cost is typed with IGV and kept without it with 7, so the last one is not exact: with it,
 * S/ 10.00 would come back as S/ 9.9999999.
 */
export const withIgv = (cost: DecimalInput, igvRate: string) => addIgv(cost, igvRate).round(6).toFixed();

/** A cost with IGV, as the API takes it. */
export const withoutIgv = (cost: DecimalInput, igvRate: string) => toUnitPrice(decimal(cost).div(factorOf(igvRate)));

/** To read: 4 decimals are enough. */
export const formatWithIgv = (cost: DecimalInput, igvRate: string, currency: Currency) =>
  formatUnitPrice(addIgv(cost, igvRate).toFixed(4), currency);

/** `18.00` as `18%`. */
export const formatRate = (igvRate: string) => `${Number(igvRate)}%`;
