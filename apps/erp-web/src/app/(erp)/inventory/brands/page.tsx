import type { Metadata } from "next";
import { BrandList } from "@/components/inventory/brand-list";

export const metadata: Metadata = { title: "Marcas" };

export default function BrandsPage() {
  return <BrandList />;
}
