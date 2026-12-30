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
