import type { Metadata } from "next";
import { DocumentGuide } from "@/components/despatch-guides/document-guide";

export const metadata: Metadata = { title: "Emitir guía" };

export default async function DocumentGuidePage({ params }: PageProps<"/sales/[id]/guide">) {
  return <DocumentGuide id={(await params).id} />;
}
