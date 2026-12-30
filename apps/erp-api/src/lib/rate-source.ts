import { limaDateSchema, toLimaDateString } from "@ticketya/shared";
import { saveExchangeRateRequestSchema } from "../schemas/exchange-rates";
import type { Bindings } from "../types";

export interface PublishedRate {
  date: string;
  buy: string;
  sell: string;
}

/** Where the official rate comes from. Answers the last one published, or throws. */
export type RateSource = () => Promise<PublishedRate>;

const SUNAT_URL = "https://www.sunat.gob.pe/a/txt/tipoCambio.txt";
const TIMEOUT_MS = 10_000;
/** A week, for the longest holidays. */
const MAX_AGE_MS = 7 * 86_400_000;

/** Reads SUNAT's line: `16/03/2026|3.446|3.453|`. Anything else is an error, never a guess. */
export function parseSunatRate(text: string): PublishedRate {
  const match = /^\s*(\d{2})\/(\d{2})\/(\d{4})\|([\d.]+)\|([\d.]+)\|?\s*$/.exec(text);
  const date = limaDateSchema.safeParse(match && `${match[3]}-${match[2]}-${match[1]}`);
  const values = saveExchangeRateRequestSchema.safeParse({ buy: match?.[4], sell: match?.[5] });
  if (!date.success || !values.success) throw new Error(`Unexpected exchange rate from SUNAT: ${text.slice(0, 80)}`);
  return { date: date.data, ...values.data };
}

/** The file SUNAT publishes for other systems. See docs/erp/exchange-rate.md. */
export function sunatRateSource(send: typeof fetch = fetch): RateSource {
  return async () => {
    const response = await send(SUNAT_URL, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`SUNAT answered ${response.status} to the exchange rate`);
    const rate = parseSunatRate(await response.text());
    // A wrong date would change another day, and a file nobody updates would look fine forever.
    const age = Date.parse(toLimaDateString(new Date())) - Date.parse(rate.date);
    if (age < 0 || age > MAX_AGE_MS) throw new Error(`SUNAT's exchange rate has an unexpected date: ${rate.date}`);
    return rate;
  };
}

/** An invented rate for today, for development and tests. */
export const fakeRateSource: RateSource = async () => ({
  date: toLimaDateString(new Date()),
  buy: "3.500",
  sell: "3.510",
});

/** The one place that chooses the source. */
export function createRateSource(env: Bindings): RateSource {
  return env.ERP_ENV === "development" ? fakeRateSource : sunatRateSource();
}
