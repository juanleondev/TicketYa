import type { Metadata } from "next";
import { PageHeader } from "@/components/common";
import { PartyList } from "@/components/parties/party-list";

export const metadata: Metadata = { title: "Proveedores" };

export default function SuppliersPage() {
  return (
    <>
      <PageHeader title="Proveedores" description="Las empresas a las que les compras." />
      <PartyList kind="supplier" />
    </>
  );
}
