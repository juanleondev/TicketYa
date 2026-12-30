import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState, PageHeader } from "@/components/common";
import { buttonVariants } from "@/components/ui/button";
import { TRANSPORT_PATH } from "@/lib/despatch-guides";

export const metadata: Metadata = { title: "Guías" };

export default function DespatchGuidesPage() {
  return (
    <>
      <PageHeader
        title="Guías"
        description="Guías de remisión para trasladar mercadería."
        actions={
          <Link href={TRANSPORT_PATH} className={buttonVariants({ variant: "outline", size: "lg" })}>
            Transporte
          </Link>
        }
      />
      <EmptyState title="Todavía no está disponible" description="Estamos construyendo esta sección." />
    </>
  );
}
