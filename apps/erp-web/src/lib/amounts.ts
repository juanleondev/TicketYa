/**
 * An amount as people type it (`1,500.5`, `S/ 1500`), as exact text with two decimals. Null when it
 * is not one, and never a guess: `3,45` could be 3.45 or 345.
 */
export function parseAmount(text: string): string | null {
  const plain = text.replace(/^\s*S\/\.?/, "").trim();
  if (!/^(\d+|\d{1,3}(,\d{3})+)(\.\d{1,2})?$/.test(plain)) return null;
  const [whole = "", decimals = ""] = plain.replaceAll(",", "").split(".");
  return `${whole.replace(/^0+(?=\d)/, "")}.${decimals.padEnd(2, "0")}`;
}

/**
 * A quantity or a price as people type it, as exact text without zeros to spare. Null when it is not a number above
 * zero, or has more digits than the API takes.
 */
export function parsePositive(text: string, { digits, decimals }: { digits: number; decimals: number }): string | null {
  const plain = text.replace(/^\s*(S\/\.?|US\$|\$)/, "").trim();
  if (!/^(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$|^\.\d+$/.test(plain)) return null;
  const [start = "", end = ""] = plain.replaceAll(",", "").split(".");
  const whole = start.replace(/^0+/, "") || "0";
  const rest = end.replace(/0+$/, "");
  if (whole.length > digits || rest.length > decimals || (whole === "0" && !rest)) return null;
  return rest ? `${whole}.${rest}` : whole;
}

const moneyFormats = {
  PEN: new Intl.NumberFormat("es-PE", { style: "currency", currency: "PEN" }),
  USD: new Intl.NumberFormat("es-PE", { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol" }),
};

/** An amount of the API: `S/ 1,250.00`, `US$ 1,250.00`. */
export const formatMoney = (amount: string, currency: "PEN" | "USD") => {
  const text = moneyFormats[currency].format(amount as Intl.StringNumericLiteral);
  return currency === "USD" ? text.replace("$", "US$") : text;
};

const quantities = new Intl.NumberFormat("es-PE", { maximumFractionDigits: 4 });

/** `12.0000` as `12`, `1250.5000` as `1,250.5`. */
export const formatQuantity = (quantity: string) => quantities.format(quantity as Intl.StringNumericLiteral);
