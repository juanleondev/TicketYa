import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/common";
import { RegisterDifferences } from "@/components/sales/register-differences";
import { buttonVariants } from "@/components/ui/button";
import { REGISTER_SALES_PATH } from "@/lib/register-sales";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Cuadre con las cajas" };

export default function RegisterDifferencesPage() {
  return (
    <>
      <PageHeader
        title="Cuadre con las cajas"
        description="Compara, día por día, las ventas de tus cajas de TicketYa con las del ERP."
        actions={
          <Link
            href={REGISTER_SALES_PATH}
            className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-11 lg:h-9")}
          >
            Ventas de cajas
          </Link>
        }
      />
      <RegisterDifferences />
    </>
  );
}
