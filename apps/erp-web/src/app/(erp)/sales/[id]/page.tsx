import type { Metadata } from "next";
import { DocumentDetail } from "@/components/sales/document-detail";

export const metadata: Metadata = { title: "Comprobante" };

export default async function SalesDocumentPage({ params }: PageProps<"/sales/[id]">) {
  return <DocumentDetail id={(await params).id} />;
}
