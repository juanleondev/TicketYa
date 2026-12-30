"use client";

import {
  Building2Icon,
  ChevronRightIcon,
  DollarSignIcon,
  FileKeyIcon,
  HistoryIcon,
  type LucideIcon,
  StoreIcon,
  UsersIcon,
} from "lucide-react";
import Link from "next/link";
import { useWorkspace } from "@/components/shell/workspace";

interface Item {
  href: string;
  label: string;
  description: string;
  icon: LucideIcon;
  /** The API refuses everyone else. */
  ownerOnly?: boolean;
}

const ITEMS: readonly Item[] = [
  {
    href: "/settings/company",
    label: "Empresa",
    description: "RUC, razón social, dirección, logo y tasa de IGV.",
    icon: Building2Icon,
  },
  {
    href: "/settings/branches",
    label: "Sucursales",
    description: "Locales, almacenes y series de comprobantes.",
    icon: StoreIcon,
  },
  {
    href: "/settings/exchange-rates",
    label: "Tipo de cambio",
    description: "Compra y venta del dólar de cada día.",
    icon: DollarSignIcon,
  },
  {
    href: "/settings/sunat",
    label: "Conexión con SUNAT",
    description: "Certificado digital y usuario SOL para enviar comprobantes.",
    icon: FileKeyIcon,
    ownerOnly: true,
  },
  {
    href: "/settings/users",
    label: "Usuarios",
    description: "Quién entra al ERP, qué puede hacer y en qué sucursales.",
    icon: UsersIcon,
    ownerOnly: true,
  },
  {
    href: "/settings/audit-log",
    label: "Historial de cambios",
    description: "Quién registró, cambió o eliminó cada dato, y cuándo.",
    icon: HistoryIcon,
    ownerOnly: true,
  },
];

export function SettingsMenu() {
  const { session } = useWorkspace();
  const isOwner = session.roles.includes("owner");
  return (
    <ul className="grid gap-3 md:grid-cols-2">
      {ITEMS.filter(({ ownerOnly }) => isOwner || !ownerOnly).map(({ href, label, description, icon: Icon }) => (
        <li key={href}>
          <Link
            href={href}
            className="flex items-center gap-3 rounded-xl border bg-card p-4 shadow-xs outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-secondary text-primary">
              <Icon className="size-5" aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{label}</span>
              <span className="block text-muted-foreground text-sm">{description}</span>
            </span>
            <ChevronRightIcon className="size-4 text-muted-foreground" aria-hidden />
          </Link>
        </li>
      ))}
    </ul>
  );
}
