import type { Metadata } from "next";
import { GuideDetail } from "@/components/despatch-guides/guide-detail";

export const metadata: Metadata = { title: "Guía de remisión" };

export default async function DespatchGuidePage({ params }: PageProps<"/despatch-guides/[id]">) {
  return <GuideDetail id={(await params).id} />;
}
