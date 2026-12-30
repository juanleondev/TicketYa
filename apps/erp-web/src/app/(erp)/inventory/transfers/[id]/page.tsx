import type { Metadata } from "next";
import { TransferDetail } from "@/components/inventory/transfer-detail";

export const metadata: Metadata = { title: "Traslado" };

export default async function TransferPage({ params }: PageProps<"/inventory/transfers/[id]">) {
  return <TransferDetail id={(await params).id} />;
}
