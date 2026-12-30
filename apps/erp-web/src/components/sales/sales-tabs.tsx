import { SectionTabs } from "@/components/shell/section-tabs";
import { REGISTER_SALES_PATH } from "@/lib/register-sales";

const TABS = [
  { href: "/sales", label: "Comprobantes" },
  { href: REGISTER_SALES_PATH, label: "Ventas de cajas" },
] as const;

/** The lists of Ventas. */
export const SalesTabs = () => <SectionTabs label="Ventas" tabs={TABS} />;
