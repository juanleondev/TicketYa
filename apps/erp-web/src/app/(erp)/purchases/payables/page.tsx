import type { Metadata } from "next";
import { PageHeader } from "@/components/common";
import { PayableList, PaySupplier } from "@/components/purchases/payable-list";

export const metadata: Metadata = { title: "Por pagar" };

export default function PayablesPage() {
  return (
    <>
      <PageHeader
        title="Por pagar"
        description="Lo que debes a tus proveedores, primero lo que vence antes."
        actions={<PaySupplier />}
      />
      <PayableList />
    </>
  );
}
