import type { Metadata } from "next";
import { PurchaseDetail } from "@/components/purchases/purchase-detail";

export const metadata: Metadata = { title: "Compra" };

export default async function PurchasePage({ params }: PageProps<"/purchases/[id]">) {
  return <PurchaseDetail id={(await params).id} />;
}
