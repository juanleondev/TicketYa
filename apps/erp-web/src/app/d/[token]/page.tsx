import type { Metadata } from "next";
import { PublicDocument } from "@/components/sales/public-document";

/** The address opens the document, so no search engine keeps it and no other site gets it. */
export const metadata: Metadata = {
  title: { absolute: "Comprobante electrónico" },
  description: "Descarga tu comprobante electrónico",
  robots: { index: false, follow: false, noarchive: true },
  referrer: "no-referrer",
};

/** Where a customer downloads their document without an account. Outside `(erp)`, which asks for a session. */
export default async function PublicDocumentPage({ params }: PageProps<"/d/[token]">) {
  return <PublicDocument token={(await params).token} />;
}
