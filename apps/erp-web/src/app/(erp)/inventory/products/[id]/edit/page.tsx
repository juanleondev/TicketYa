import type { Metadata } from "next";
import { EditProduct } from "@/components/products/product-form";

export const metadata: Metadata = { title: "Editar producto" };

export default async function EditProductPage({ params }: PageProps<"/inventory/products/[id]/edit">) {
  return <EditProduct id={(await params).id} />;
}
