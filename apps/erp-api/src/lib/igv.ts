import { type Decimal, decimal, sum, toAmount } from "@ticketya/erp-db/decimal";

const CENT = "0.01";
const ROUND_DOWN = 0;

const factorOf = (percentage: string) => decimal(percentage).div("100").plus("1");

/** A price with IGV, without it. Not rounded. */
export const withoutIgv = (price: string, percentage: string): Decimal => decimal(price).div(factorOf(percentage));

/**
 * Takes the IGV out of what the taxed lines of a document cost, so that the customer pays exactly the
 * prices they were told. The base of the document is its total without IGV, rounded once; each line
 * gets its own rounded down, and the céntimos left go to the lines that lost most. Rounding every line
 * by itself would add up the differences, and SUNAT refuses a document of many lines for it.
 *
 * `percentage` is above zero. A line always keeps at least one céntimo of IGV; one of a single céntimo
 * has no base left, so it cannot be sold.
 */
export function splitIgv(totals: readonly string[], percentage: string): { value: string; igv: string }[] {
  const factor = factorOf(percentage);
  const lines = totals.map((total, index) => {
    const exact = decimal(total).div(factor);
    const value = exact.round(2, ROUND_DOWN);
    return { index, total, value, lost: exact.minus(value) };
  });
  let left = decimal(toAmount(sum(totals).div(factor))).minus(sum(lines.map(({ value }) => value)));
  for (const line of [...lines].sort((a, b) => b.lost.cmp(a.lost) || a.index - b.index)) {
    if (left.lte("0")) break;
    if (line.value.plus(CENT).gte(line.total)) continue;
    line.value = line.value.plus(CENT);
    left = left.minus(CENT);
  }
  return lines.map(({ total, value }) => ({ value: toAmount(value), igv: toAmount(decimal(total).minus(value)) }));
}
