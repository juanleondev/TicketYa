import type { Metadata } from "next";
import { AdjustmentList } from "@/components/inventory/adjustment-list";

export const metadata: Metadata = { title: "Ajustes de stock" };

export default function AdjustmentsPage() {
  return <AdjustmentList />;
}
