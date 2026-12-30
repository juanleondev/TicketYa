import type { Metadata } from "next";
import { FamilyList } from "@/components/inventory/family-list";

export const metadata: Metadata = { title: "Familias y grupos" };

export default function FamiliesPage() {
  return <FamilyList />;
}
