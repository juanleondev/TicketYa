import {
  FileSpreadsheetIcon,
  ListChecksIcon,
  type LucideIcon,
  MonitorSmartphoneIcon,
  PackageIcon,
  ReceiptTextIcon,
  SettingsIcon,
  UsersIcon,
} from "lucide-react";

export const ADMIN_NAV: readonly { href: string; label: string; icon: LucideIcon }[] = [
  { href: "/admin", label: "Notas de venta", icon: ReceiptTextIcon },
  { href: "/admin/items", label: "Ítems por conciliar", icon: ListChecksIcon },
  { href: "/admin/catalog", label: "Catálogo", icon: PackageIcon },
  { href: "/admin/registers", label: "Cajas", icon: MonitorSmartphoneIcon },
  { href: "/admin/team", label: "Equipo", icon: UsersIcon },
  { href: "/admin/settings", label: "Ajustes", icon: SettingsIcon },
  { href: "/admin/exports", label: "Exportaciones", icon: FileSpreadsheetIcon },
];
