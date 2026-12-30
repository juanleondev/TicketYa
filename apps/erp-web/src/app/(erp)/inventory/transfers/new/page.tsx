import type { Metadata } from "next";
import { NewTransfer } from "@/components/inventory/new-transfer";

export const metadata: Metadata = { title: "Nuevo traslado" };

export default function NewTransferPage() {
  return <NewTransfer />;
}
