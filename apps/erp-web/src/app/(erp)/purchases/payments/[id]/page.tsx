import type { Metadata } from "next";
import { SupplierPaymentDetail } from "@/components/purchases/supplier-payment-detail";

export const metadata: Metadata = { title: "Pago a proveedor" };

export default async function SupplierPaymentPage({ params }: PageProps<"/purchases/payments/[id]">) {
  return <SupplierPaymentDetail id={(await params).id} />;
}
