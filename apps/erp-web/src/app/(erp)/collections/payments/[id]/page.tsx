import type { Metadata } from "next";
import { PaymentDetail } from "@/components/collections/payment-detail";

export const metadata: Metadata = { title: "Cobro" };

export default async function PaymentPage({ params }: PageProps<"/collections/payments/[id]">) {
  return <PaymentDetail id={(await params).id} />;
}
