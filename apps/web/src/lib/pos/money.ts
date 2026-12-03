import type { Cents } from "@ticketya/shared";

/**
 * Parsing and formatting of what sellers type. Money stays in integer
 * céntimos; soles strings only exist in inputs.
 */

const SOLES_PATTERN = /^\d+(?:[.,]\d{0,2})?$/;
const QUANTITY_PATTERN = /^\d+(?:[.,]\d{0,3})?$/;

/** Parses a soles amount typed by a seller ("12", "12.5", "12,50") into céntimos; null when invalid. */
export function parseSoles(input: string): Cents | null {
  const text = input.trim().replace(/^s\/\s*/i, "");
  if (!SOLES_PATTERN.test(text)) return null;
  const [whole = "0", fraction = ""] = text.replace(",", ".").split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

/** Céntimos as an input value: "12.50". */
export function centsToInput(cents: Cents): string {
  return (cents / 100).toFixed(2);
}

/** Parses a positive quantity with up to 3 decimals ("2", "1.5", "0,125"); null when invalid or zero. */
export function parseQuantity(input: string): number | null {
  const text = input.trim();
  if (!QUANTITY_PATTERN.test(text)) return null;
  const value = Math.round(Number(text.replace(",", ".")) * 1000) / 1000;
  return value > 0 ? value : null;
}

/** Quantity for display and inputs: "1", "2.5", "0.125". */
export function formatQuantity(quantity: number): string {
  return String(Math.round(quantity * 1000) / 1000);
}
