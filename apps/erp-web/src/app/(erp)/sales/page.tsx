import type { Metadata } from "next";
import { ComingSoon } from "@/components/common";

export const metadata: Metadata = { title: "Ventas" };

export default function SalesPage() {
  return <ComingSoon title="Ventas" description="Facturas, boletas, notas de crédito y cotizaciones." />;
}
