/**
 * All amounts are stored and transported as integer céntimos (1 PEN = 100).
 * Floating point soles only exist at the UI boundary.
 */
export type Cents = number;

export function toCents(soles: number): Cents {
  return Math.round(soles * 100);
}

export function fromCents(cents: Cents): number {
  return cents / 100;
}

const penFormatter = new Intl.NumberFormat("es-PE", {
  style: "currency",
  currency: "PEN",
});

export function formatUSD(cents: Cents): string {
  return `US$ ${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatPEN(cents: Cents): string {
  return penFormatter.format(fromCents(cents));
}
