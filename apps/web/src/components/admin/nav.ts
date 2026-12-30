import {
  FileSpreadsheetIcon,
  ListChecksIcon,
  type LucideIcon,
  MonitorSmartphoneIcon,
  PackageIcon,
  ReceiptTextIcon,
  SendIcon,
  SettingsIcon,
  StoreIcon,
  UsersIcon,
  WalletIcon,
} from "lucide-react";

export const ADMIN_NAV: readonly { href: string; label: string; icon: LucideIcon }[] = [
  { href: "/admin", label: "Notas de venta", icon: ReceiptTextIcon },
  { href: "/admin/items", label: "Ítems por conciliar", icon: ListChecksIcon },
  { href: "/admin/cash", label: "Movimientos de caja", icon: WalletIcon },
  { href: "/admin/catalog", label: "Catálogo", icon: PackageIcon },
  { href: "/admin/stores", label: "Tiendas", icon: StoreIcon },
  { href: "/admin/registers", label: "Cajas", icon: MonitorSmartphoneIcon },
  { href: "/admin/team", label: "Equipo", icon: UsersIcon },
  { href: "/admin/settings", label: "Ajustes", icon: SettingsIcon },
  { href: "/admin/exports", label: "Exportaciones", icon: FileSpreadsheetIcon },
];

/** Only for a business with the ERP. */
export const ERP_DELIVERIES_NAV: (typeof ADMIN_NAV)[number] = {
  href: "/admin/erp",
  label: "Envíos al ERP",
  icon: SendIcon,
};
