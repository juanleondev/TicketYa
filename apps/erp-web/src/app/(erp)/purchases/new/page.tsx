import type { Metadata } from "next";
import { NewPurchase } from "@/components/purchases/purchase-form";

export const metadata: Metadata = { title: "Registrar compra" };

export default function NewPurchasePage() {
  return <NewPurchase />;
}
