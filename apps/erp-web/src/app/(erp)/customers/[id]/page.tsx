import type { Metadata } from "next";
import { PartyDetail } from "@/components/parties/party-detail";

// Never the name: titles stay in the history of the browser.
export const metadata: Metadata = { title: "Cliente" };

export default async function CustomerPage({ params }: PageProps<"/customers/[id]">) {
  return <PartyDetail kind="customer" id={(await params).id} />;
}
