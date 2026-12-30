import type { Metadata } from "next";
import { CollectionsTabs } from "@/components/collections/collections-tabs";
import { RefundList } from "@/components/collections/refund-list";
import { PageHeader } from "@/components/common";

export const metadata: Metadata = { title: "Devoluciones" };

export default function RefundsPage() {
  return (
    <>
      <PageHeader title="Devoluciones" description="El dinero que ya devolviste a tus clientes." />
      <CollectionsTabs />
      <RefundList />
    </>
  );
}
