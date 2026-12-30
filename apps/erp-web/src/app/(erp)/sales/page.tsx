import type { Metadata } from "next";
import { SalesHome } from "@/components/sales/sales-home";

export const metadata: Metadata = { title: "Ventas" };

export default function SalesPage() {
  return <SalesHome />;
}
