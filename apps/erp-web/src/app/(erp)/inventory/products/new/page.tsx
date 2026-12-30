import type { Metadata } from "next";
import { NewProduct } from "@/components/products/product-form";

export const metadata: Metadata = { title: "Nuevo producto" };

export default async function NewProductPage({ searchParams }: PageProps<"/inventory/products/new">) {
  const { from } = await searchParams;
  return <NewProduct from={typeof from === "string" ? from : undefined} />;
}
