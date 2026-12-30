import type { ReactNode } from "react";
import { SectionTabs } from "@/components/shell/section-tabs";

const TABS = [
  { href: "/purchases", label: "Compras" },
  { href: "/purchases/payables", label: "Por pagar" },
];

export default function PurchasesLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SectionTabs label="Compras" tabs={TABS} />
      {children}
    </>
  );
}
