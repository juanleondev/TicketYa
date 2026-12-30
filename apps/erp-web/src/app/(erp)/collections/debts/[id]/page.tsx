import type { Metadata } from "next";
import { CustomerStatement } from "@/components/collections/customer-statement";

export const metadata: Metadata = { title: "Estado de cuenta" };

export default async function StatementPage({ params }: PageProps<"/collections/debts/[id]">) {
  return <CustomerStatement customerId={(await params).id} />;
}
