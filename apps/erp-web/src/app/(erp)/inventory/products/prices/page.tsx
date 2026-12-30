import type { Metadata } from "next";
import { ChangePrices } from "@/components/products/change-prices";

export const metadata: Metadata = { title: "Cambiar precios" };

export default function ChangePricesPage() {
  return <ChangePrices />;
}
