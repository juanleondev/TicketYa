import type { Metadata } from "next";
import { RegisterSaleDetail } from "@/components/sales/register-sale-detail";

export const metadata: Metadata = { title: "Venta de caja" };

export default async function RegisterSalePage({ params }: PageProps<"/sales/registers/[id]">) {
  return <RegisterSaleDetail id={(await params).id} />;
}
