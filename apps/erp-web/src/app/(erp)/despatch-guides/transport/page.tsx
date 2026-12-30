import type { Metadata } from "next";
import { TransportList } from "@/components/despatch-guides/transport-list";

export const metadata: Metadata = { title: "Transporte" };

export default function TransportPage() {
  return <TransportList />;
}
