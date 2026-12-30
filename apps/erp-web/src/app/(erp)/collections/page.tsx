import type { Metadata } from "next";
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
      <DebtList />
    </>
  );
}
