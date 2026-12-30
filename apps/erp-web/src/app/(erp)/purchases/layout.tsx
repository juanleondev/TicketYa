import type { ReactNode } from "react";
import { SectionTabs } from "@/components/shell/section-tabs";
import { SUPPLIER_PAYMENTS_PATH } from "@/lib/supplier-payments";

const TABS = [
  { href: "/purchases", label: "Compras" },
  { href: "/purchases/payables", label: "Por pagar" },
  { href: SUPPLIER_PAYMENTS_PATH, label: "Pagos" },
];

export default function PurchasesLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SectionTabs label="Compras" tabs={TABS} />
      {children}
    </>
  );
}
