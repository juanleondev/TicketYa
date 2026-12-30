import type { Metadata } from "next";
import { PartyList } from "@/components/parties/party-list";

export const metadata: Metadata = { title: "Proveedores" };

export default function SuppliersPage() {
  return <PartyList kind="supplier" />;
}
