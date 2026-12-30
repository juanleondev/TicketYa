import type { Metadata } from "next";
import { ProductKardex } from "@/components/inventory/product-kardex";

export const metadata: Metadata = { title: "Kardex" };

export default async function KardexPage({ params }: PageProps<"/inventory/stock/[id]">) {
  return <ProductKardex id={(await params).id} />;
}
