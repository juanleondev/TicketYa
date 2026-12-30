import type { Metadata } from "next";
import { ComingSoon } from "@/components/common";

export const metadata: Metadata = { title: "Clientes" };

export default function CustomersPage() {
  return <ComingSoon title="Clientes" description="Tus clientes, con su RUC o DNI." />;
}
