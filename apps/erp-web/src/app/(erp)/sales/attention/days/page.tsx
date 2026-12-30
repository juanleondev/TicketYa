import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/common";
import { DaysList } from "@/components/sunat/days-list";
import { buttonVariants } from "@/components/ui/button";

export const metadata: Metadata = { title: "Emitidos y aceptados" };

export default function SunatDaysPage() {
  return (
    <>
      <PageHeader
        title="Emitidos y aceptados"
        description="Cuántos comprobantes emitiste cada día y cuántos aceptó SUNAT."
        actions={
          <Link
            href="/sales/attention"
            className={buttonVariants({ variant: "outline", size: "lg", className: "h-11 lg:h-9" })}
          >
            Comprobantes por revisar
          </Link>
        }
      />
      <DaysList />
    </>
  );
}
