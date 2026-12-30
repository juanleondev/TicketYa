import type { Metadata } from "next";
import { NewAdjustment } from "@/components/inventory/adjustment-form";

export const metadata: Metadata = { title: "Nuevo ajuste" };

export default async function NewAdjustmentPage({ searchParams }: PageProps<"/inventory/adjustments/new">) {
  const { from } = await searchParams;
  return <NewAdjustment from={typeof from === "string" ? from : undefined} />;
}
