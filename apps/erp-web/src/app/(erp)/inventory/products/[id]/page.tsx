import type { Metadata } from "next";
import { ProductDetail } from "@/components/products/product-detail";

export const metadata: Metadata = { title: "Producto" };

export default async function ProductPage({ params }: PageProps<"/inventory/products/[id]">) {
  return <ProductDetail id={(await params).id} />;
}
