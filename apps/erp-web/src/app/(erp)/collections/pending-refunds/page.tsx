import type { Metadata } from "next";
import { CollectionsTabs } from "@/components/collections/collections-tabs";
import { PendingRefundList } from "@/components/collections/pending-refund-list";
import { PageHeader } from "@/components/common";

export const metadata: Metadata = { title: "Por devolver" };

export default function PendingRefundsPage() {
  return (
    <>
      <PageHeader
        title="Por devolver"
        description="Dinero de tus clientes: lo que ya habían pagado de una venta que después se anuló o tuvo una nota de crédito."
      />
      <CollectionsTabs />
      <PendingRefundList />
    </>
  );
}
