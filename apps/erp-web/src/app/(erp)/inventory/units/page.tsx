import type { Metadata } from "next";
import { UnitList } from "@/components/inventory/unit-list";

export const metadata: Metadata = { title: "Unidades" };

export default function UnitsPage() {
  return <UnitList />;
}
