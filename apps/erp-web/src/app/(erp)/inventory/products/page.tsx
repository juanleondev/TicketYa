import type { Metadata } from "next";
import { ProductList } from "@/components/products/product-list";

export const metadata: Metadata = { title: "Productos" };

export default function ProductsPage() {
  return <ProductList />;
}
