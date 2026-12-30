import type { Metadata } from "next";
import { NewSupplierCreditNote } from "@/components/purchases/credit-note-form";

export const metadata: Metadata = { title: "Nota de crédito del proveedor" };

export default async function SupplierCreditNotePage({ params }: PageProps<"/purchases/[id]/credit-note">) {
  return <NewSupplierCreditNote id={(await params).id} />;
}
