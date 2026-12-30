import { redirect } from "next/navigation";
import { PRODUCTS_PATH } from "@/lib/products";

export default function InventoryPage() {
  redirect(PRODUCTS_PATH);
}
