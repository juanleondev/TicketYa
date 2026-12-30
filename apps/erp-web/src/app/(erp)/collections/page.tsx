import type { Metadata } from "next";
import { CollectionsTabs } from "@/components/collections/collections-tabs";
import { DebtList } from "@/components/collections/debt-list";
import { PageHeader } from "@/components/common";

export const metadata: Metadata = { title: "Cobranzas" };

export default function CollectionsPage() {
  return (
    <>
      <PageHeader
        title="Cobranzas"
        description="Lo que cada cliente debe por sus compras al crédito, y desde cuándo."
      />
      <CollectionsTabs />
      <DebtList />
    </>
  );
}
