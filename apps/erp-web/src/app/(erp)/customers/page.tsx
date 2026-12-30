import type { Metadata } from "next";
import { PageHeader } from "@/components/common";
import { PartyList } from "@/components/parties/party-list";

export const metadata: Metadata = { title: "Clientes" };

export default function CustomersPage() {
  return (
    <>
      <PageHeader title="Clientes" description="Tus clientes, con su RUC o DNI." />
      <PartyList kind="customer" />
    </>
  );
}
