import type { Metadata } from "next";
import { EditPurchase } from "@/components/purchases/purchase-form";

export const metadata: Metadata = { title: "Continuar borrador" };

export default async function EditPurchasePage({ params }: PageProps<"/purchases/[id]/edit">) {
  return <EditPurchase id={(await params).id} />;
}
