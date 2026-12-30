import type { ReactNode } from "react";
import { InventoryTabs } from "@/components/inventory/inventory-tabs";

export default function InventoryLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <InventoryTabs />
      {children}
    </>
  );
}
