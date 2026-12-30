import type { Metadata } from "next";
import { PartyDetail } from "@/components/parties/party-detail";

// Never the name: titles stay in the history of the browser.
export const metadata: Metadata = { title: "Proveedor" };

export default async function SupplierPage({ params }: PageProps<"/suppliers/[id]">) {
  return <PartyDetail kind="supplier" id={(await params).id} />;
}
