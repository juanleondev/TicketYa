import type { Metadata } from "next";
import { ComingSoon } from "@/components/common";
import { InventoryTabs } from "@/components/inventory/inventory-tabs";

export const metadata: Metadata = { title: "Inventario" };

export default function InventoryPage() {
  return (
    <>
      <InventoryTabs />
      <ComingSoon title="Inventario" description="Productos, precios y stock por almacén." />
    </>
  );
}
