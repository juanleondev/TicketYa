import type { Metadata } from "next";
import { RefundDetail } from "@/components/collections/refund-detail";

export const metadata: Metadata = { title: "Devolución" };

export default async function RefundPage({ params }: PageProps<"/collections/refunds/[id]">) {
  return <RefundDetail id={(await params).id} />;
}
