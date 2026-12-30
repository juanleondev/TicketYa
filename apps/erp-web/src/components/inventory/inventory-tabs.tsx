"use client";

import { SectionTabs } from "@/components/shell/section-tabs";
import { PRODUCTS_PATH } from "@/lib/products";
import { ADJUSTMENTS_PATH } from "@/lib/stock-adjustments";
import { COUNTS_PATH } from "@/lib/stock-counts";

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
export const InventoryTabs = () => <SectionTabs label="Inventario" tabs={TABS} />;
