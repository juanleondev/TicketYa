import type { Metadata } from "next";
import { PageHeader } from "@/components/common";
import { PurchaseList } from "@/components/purchases/purchase-list";

export const metadata: Metadata = { title: "Compras" };

export default function PurchasesPage() {
  return (
    <>
      <PageHeader title="Compras" description="Lo que compras a tus proveedores." />
      <PurchaseList />
    </>
  );
}
