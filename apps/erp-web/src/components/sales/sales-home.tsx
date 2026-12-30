"use client";

import { PlusIcon } from "lucide-react";
import Link from "next/link";
import { EmptyState, PageHeader } from "@/components/common";
import { useWorkspace } from "@/components/shell/workspace";
import { buttonVariants } from "@/components/ui/button";
import { canIssue } from "@/lib/sales-document";

export function SalesHome() {
  const { session } = useWorkspace();
  return (
    <>
      <PageHeader
        title="Ventas"
        description="Facturas, boletas, notas de crédito y cotizaciones."
        actions={
          canIssue(session.roles) ? (
            <Link href="/sales/new" className={buttonVariants({ size: "lg", className: "h-11 lg:h-9" })}>
              <PlusIcon /> Emitir comprobante
            </Link>
          ) : null
        }
      />
      <EmptyState title="La lista todavía no está disponible" description="Estamos construyendo esta sección." />
    </>
  );
}
