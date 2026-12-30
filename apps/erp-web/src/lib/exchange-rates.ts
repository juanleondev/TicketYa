import { type SaveExchangeRateRequest, saveExchangeRateRequestSchema } from "@ticketya/erp-api/schemas/exchange-rates";
import { InputError } from "./api";

/**
 * What was typed, as the API takes it. A comma is a decimal point here: a rate goes from 1 to 20, so
 * `3,752` cannot be three thousand.
 */
export function parseRates(buy: string, sell: string): Pick<SaveExchangeRateRequest, "buy" | "sell"> {
  const result = saveExchangeRateRequestSchema.safeParse({
    buy: buy.trim().replace(",", "."),
    sell: sell.trim().replace(",", "."),
  });
  if (result.success) return result.data;
  if (isRate(buy) && isRate(sell)) {
    throw new InputError("La venta no puede ser menor que la compra.");
  }
  throw new InputError("Escribe la compra y la venta en soles por dólar, así: 3.752");
}

const isRate = (text: string) => {
  const value = text.trim().replace(",", ".");
  return saveExchangeRateRequestSchema.safeParse({ buy: value, sell: value }).success;
};
