import type { Metadata } from "next";
import { TransferGuide } from "@/components/despatch-guides/transfer-guide";

export const metadata: Metadata = { title: "Emitir guía" };

export default async function TransferGuidePage({ params }: PageProps<"/inventory/transfers/[id]/guide">) {
  return <TransferGuide id={(await params).id} />;
}
