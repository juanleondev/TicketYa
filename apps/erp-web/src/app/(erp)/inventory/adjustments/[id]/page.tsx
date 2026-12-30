import type { Metadata } from "next";
import { AdjustmentDetails } from "@/components/inventory/adjustment-details";

export const metadata: Metadata = { title: "Ajuste de stock" };

export default async function AdjustmentPage({ params }: PageProps<"/inventory/adjustments/[id]">) {
  return <AdjustmentDetails id={(await params).id} />;
}
