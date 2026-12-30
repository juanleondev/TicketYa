import type { Metadata } from "next";
import { BranchSettings } from "@/components/settings/branch-settings";

export const metadata: Metadata = { title: "Sucursales" };

export default function BranchesPage() {
  return <BranchSettings />;
}
