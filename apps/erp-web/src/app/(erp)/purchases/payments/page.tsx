import type { Metadata } from "next";
import { PageHeader } from "@/components/common";
import { SupplierPaymentList } from "@/components/purchases/supplier-payment-list";

export const metadata: Metadata = { title: "Pagos a proveedores" };

export default function SupplierPaymentsPage() {
  return (
    <>
      <PageHeader title="Pagos" description="Lo que pagaste a tus proveedores, primero lo último." />
      <SupplierPaymentList />
    </>
  );
}
