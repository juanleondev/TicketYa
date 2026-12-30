import type { Metadata } from "next";
import { IssueDocument } from "@/components/sales/issue-document";

export const metadata: Metadata = { title: "Emitir comprobante" };

export default function IssueDocumentPage() {
  return <IssueDocument />;
}
