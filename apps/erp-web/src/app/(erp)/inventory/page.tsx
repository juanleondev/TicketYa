import type { Metadata } from "next";
import { ComingSoon } from "@/components/common";

export const metadata: Metadata = { title: "Inventario" };

export default function InventoryPage() {
  return <ComingSoon title="Inventario" description="Tus productos y sus precios." />;
}
