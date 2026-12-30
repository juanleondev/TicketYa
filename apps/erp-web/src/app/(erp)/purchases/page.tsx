import type { Metadata } from "next";
import { ComingSoon } from "@/components/common";

export const metadata: Metadata = { title: "Compras" };

export default function PurchasesPage() {
  return <ComingSoon title="Compras" description="Lo que compras a tus proveedores y lo que les debes." />;
}
