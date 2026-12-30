import type { Metadata } from "next";
import { GuideList } from "@/components/guides/guide-list";

export const metadata: Metadata = { title: "Guías" };

export default function DespatchGuidesPage() {
  return <GuideList />;
}
