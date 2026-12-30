import type { Metadata } from "next";
import { PartyList } from "@/components/parties/party-list";

export const metadata: Metadata = { title: "Clientes" };

export default function CustomersPage() {
  return <PartyList kind="customer" />;
}
