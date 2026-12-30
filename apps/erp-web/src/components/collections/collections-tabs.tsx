import { SectionTabs } from "@/components/shell/section-tabs";
import { PAYMENTS_PATH } from "@/lib/collections";

const TABS = [
  { href: "/collections", label: "Deudas" },
  { href: PAYMENTS_PATH, label: "Cobros" },
] as const;

/** The screens of Cobranzas. */
export const CollectionsTabs = () => <SectionTabs label="Cobranzas" tabs={TABS} />;
