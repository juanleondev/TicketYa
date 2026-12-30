import { SectionTabs } from "@/components/shell/section-tabs";
import { PAYMENTS_PATH, PENDING_REFUNDS_PATH, REFUNDS_PATH } from "@/lib/collections";

const TABS = [
  { href: "/collections", label: "Deudas" },
  { href: PAYMENTS_PATH, label: "Cobros" },
  { href: PENDING_REFUNDS_PATH, label: "Por devolver" },
  { href: REFUNDS_PATH, label: "Devoluciones" },
] as const;

/** The screens of Cobranzas. */
export const CollectionsTabs = () => <SectionTabs label="Cobranzas" tabs={TABS} />;
