"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { PRODUCTS_PATH } from "@/lib/products";
import { ADJUSTMENTS_PATH } from "@/lib/stock-adjustments";
import { COUNTS_PATH } from "@/lib/stock-counts";
import { cn } from "@/lib/utils";

const TABS = [
  { href: PRODUCTS_PATH, label: "Productos" },
  { href: "/inventory/stock", label: "Stock" },
  { href: "/inventory/transfers", label: "Traslados" },
  { href: ADJUSTMENTS_PATH, label: "Ajustes" },
  { href: COUNTS_PATH, label: "Conteos" },
  { href: "/inventory/families", label: "Familias y grupos" },
  { href: "/inventory/brands", label: "Marcas" },
  { href: "/inventory/units", label: "Unidades" },
] as const;

/** The screens of Inventario. */
export function InventoryTabs() {
  const pathname = usePathname();
  const isActive = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  return (
    <nav aria-label="Inventario" className="mb-6 flex gap-1 overflow-x-auto border-b">
      {TABS.map(({ href, label }) => (
        <Link
          key={href}
          href={href}
          aria-current={isActive(href) ? "page" : undefined}
          className={cn(
            "flex h-11 items-center whitespace-nowrap border-transparent border-b-2 px-3 text-muted-foreground text-sm outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50",
            isActive(href) && "border-primary font-medium text-primary",
          )}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
