import type { Metadata } from "next";
import { PageHeader } from "@/components/common";
import { StockList } from "@/components/inventory/stock-list";

export const metadata: Metadata = { title: "Stock" };

export default function StockPage() {
  return (
    <>
      <PageHeader title="Stock" description="Cuánto hay de cada producto en cada almacén." />
      <StockList />
    </>
  );
}
