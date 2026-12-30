import type { Metadata } from "next";
import { CollectionsTabs } from "@/components/collections/collections-tabs";
import { PaymentList } from "@/components/collections/payment-list";
import { PageHeader } from "@/components/common";

export const metadata: Metadata = { title: "Cobros" };

export default function PaymentsPage() {
  return (
    <>
      <PageHeader title="Cobros" description="Lo que tus clientes pagaron de sus compras al crédito." />
      <CollectionsTabs />
      <PaymentList />
    </>
  );
}
