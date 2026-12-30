import type { Metadata } from "next";
import { TransferList } from "@/components/inventory/transfer-list";

export const metadata: Metadata = { title: "Traslados" };

export default function TransferListPage() {
  return <TransferList />;
}
