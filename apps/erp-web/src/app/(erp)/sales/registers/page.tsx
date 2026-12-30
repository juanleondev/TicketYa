import type { Metadata } from "next";
import { RegisterSales } from "@/components/sales/register-sales";

export const metadata: Metadata = { title: "Ventas de cajas" };

export default function RegisterSalesPage() {
  return <RegisterSales />;
}
