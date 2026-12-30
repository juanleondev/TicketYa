import type { Metadata } from "next";
import { CountList } from "@/components/inventory/count-list";

export const metadata: Metadata = { title: "Conteos" };

export default function CountsPage() {
  return <CountList />;
}
