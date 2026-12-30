import type { Metadata } from "next";
import { CountDetails } from "@/components/inventory/count-details";

export const metadata: Metadata = { title: "Conteo" };

export default async function CountPage({ params }: PageProps<"/inventory/counts/[id]">) {
  return <CountDetails id={(await params).id} />;
}
