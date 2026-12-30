import type { Metadata } from "next";
import { ExchangeRates } from "@/components/settings/exchange-rates";

export const metadata: Metadata = { title: "Tipo de cambio" };

export default function ExchangeRatesPage() {
  return <ExchangeRates />;
}
