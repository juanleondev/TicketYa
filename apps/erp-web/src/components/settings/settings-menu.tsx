"use client";

import { ChevronRightIcon, HistoryIcon, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { EmptyState } from "@/components/common";
import { useWorkspace } from "@/components/shell/workspace";

interface Item {
  href: string;
  label: string;
  description: string;
  icon: LucideIcon;
}

/** Only for the owner: the API refuses everyone else. */
const OWNER_ITEMS: readonly Item[] = [
  {
    href: "/settings/audit-log",
    label: "Historial de cambios",
    description: "Quién registró, cambió o eliminó cada dato, y cuándo.",
    icon: HistoryIcon,
  },
];

export function SettingsMenu() {
  const { session } = useWorkspace();
  if (!session.roles.includes("owner")) {
    return (
      <EmptyState
        title="No tienes permiso para la configuración"
        description="Pide los cambios que necesites a quien administra tu empresa."
      />
    );
  }
  return (
    <ul className="grid gap-3 md:grid-cols-2">
      {OWNER_ITEMS.map(({ href, label, description, icon: Icon }) => (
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
