import type { Metadata } from "next";
import { NewCreditNote } from "@/components/sales/credit-note-form";

export const metadata: Metadata = { title: "Nota de crédito" };

export default async function NewCreditNotePage({ params }: PageProps<"/sales/[id]/credit-note">) {
  return <NewCreditNote id={(await params).id} />;
}
