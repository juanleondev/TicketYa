import {
  HandCoinsIcon,
  HandshakeIcon,
  type LucideIcon,
  PackageIcon,
  ReceiptTextIcon,
  SettingsIcon,
  ShoppingCartIcon,
  TruckIcon,
  UsersIcon,
} from "lucide-react";

export const ERP_NAV: readonly { href: string; label: string; icon: LucideIcon }[] = [
  { href: "/sales", label: "Ventas", icon: ReceiptTextIcon },
  { href: "/collections", label: "Cobranzas", icon: HandCoinsIcon },
  { href: "/purchases", label: "Compras", icon: ShoppingCartIcon },
  { href: "/inventory", label: "Inventario", icon: PackageIcon },
  { href: "/despatch-guides", label: "Guías", icon: TruckIcon },
  { href: "/customers", label: "Clientes", icon: UsersIcon },
  { href: "/suppliers", label: "Proveedores", icon: HandshakeIcon },
  { href: "/settings", label: "Configuración", icon: SettingsIcon },
];
