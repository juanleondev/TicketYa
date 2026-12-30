/** Decimals of each kind of number: how many the API keeps, and how many are always shown. */
const DECIMALS = {
  amount: { max: 2, min: 2 },
  /** Unit prices and costs. */
  price: { max: 7, min: 2 },
  quantity: { max: 4, min: 0 },
};
export type AmountKind = keyof typeof DECIMALS;
export type Currency = "PEN" | "USD";
const SYMBOLS: Record<Currency, RegExp> = { PEN: /^\s*S\/\.?/, USD: /^\s*(US)?\$/ };

/**
 * An amount as people type it (`1,500.5`, `S/ 1500`), as exact text with its decimals. Null when it
 * is not one or has more decimals than are kept, and never a guess: `3,45` could be 3.45 or 345. Only the
 * symbol of its own currency may be there: a price copied in soles is not one in dollars.
 */
export function parseAmount(text: string, kind: AmountKind = "amount", currency: Currency = "PEN"): string | null {
  const { max, min } = DECIMALS[kind];
  const plain = (kind === "quantity" ? text : text.replace(SYMBOLS[currency], "")).trim();
  if (!/^(\d+|[1-9]\d{0,2}(,\d{3})+)(\.\d+)?$/.test(plain)) return null;
  const [whole = "", typed = ""] = plain.replaceAll(",", "").split(".");
  const decimals = typed.replace(/0+$/, "").padEnd(min, "0");
  if (decimals.length > max) return null;
  return whole.replace(/^0+(?=\d)/, "") + (decimals && `.${decimals}`);
}

/** `1500.5` as `1,500.50`. Anything else stays as it is. */
export function formatAmount(value: string, kind: AmountKind = "amount", currency: Currency = "PEN"): string {
  const [whole = "", decimals] = (parseAmount(value, kind, currency) ?? "").split(".");
  if (!whole) return value;
  return whole.replace(/\B(?=(\d{3})+$)/g, ",") + (decimals ? `.${decimals}` : "");
}

const moneyFormats = {
  PEN: new Intl.NumberFormat("es-PE", { style: "currency", currency: "PEN" }),
  USD: new Intl.NumberFormat("es-PE", { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol" }),
};

/** With up to 7 decimals, as unit prices are kept: `S/ 0.035`. */
export function formatUnitPrice(price: string, currency: Currency): string {
  const [whole = "", decimals = ""] = price.split(".");
  return `${formatMoney(whole, currency).slice(0, -3)}.${decimals.replace(/0+$/, "").padEnd(2, "0")}`;
}

/** An amount of the API: `S/ 1,250.00`, `US$ 1,250.00`. */
export const formatMoney = (amount: string, currency: Currency) => {
  const text = moneyFormats[currency].format(amount as Intl.StringNumericLiteral);
  return currency === "USD" ? text.replace("$", "US$") : text;
};

const quantities = new Intl.NumberFormat("es-PE", { maximumFractionDigits: 4 });

/** `12.0000` as `12`, `1250.5000` as `1,250.5`. */
export const formatQuantity = (quantity: string) => quantities.format(quantity as Intl.StringNumericLiteral);
