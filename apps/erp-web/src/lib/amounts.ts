/** Decimals of each kind of number: how many the API keeps, and how many are always shown. */
const DECIMALS = {
  amount: { max: 2, min: 2 },
  /** Unit prices and costs. */
  price: { max: 7, min: 2 },
  quantity: { max: 4, min: 0 },
};
export type AmountKind = keyof typeof DECIMALS;

/**
 * An amount as people type it (`1,500.5`, `S/ 1500`), as exact text with its decimals. Null when it
 * is not one or has more decimals than are kept, and never a guess: `3,45` could be 3.45 or 345.
 */
export function parseAmount(text: string, kind: AmountKind = "amount"): string | null {
  const { max, min } = DECIMALS[kind];
  const plain = text.replace(/^\s*S\/\.?/, "").trim();
  if (!/^(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/.test(plain)) return null;
  const [whole = "", typed = ""] = plain.replaceAll(",", "").split(".");
  const decimals = typed.replace(/0+$/, "").padEnd(min, "0");
  if (decimals.length > max) return null;
  return whole.replace(/^0+(?=\d)/, "") + (decimals && `.${decimals}`);
}

/** `1500.5` as `1,500.50`. Anything else stays as it is. */
export function formatAmount(value: string, kind: AmountKind = "amount"): string {
  const [whole = "", decimals] = (parseAmount(value, kind) ?? "").split(".");
  if (!whole) return value;
  return whole.replace(/\B(?=(\d{3})+$)/g, ",") + (decimals ? `.${decimals}` : "");
}
