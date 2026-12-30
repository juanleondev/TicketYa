import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState, PageHeader } from "@/components/common";
import { buttonVariants } from "@/components/ui/button";
import { NEW_GUIDE_PATH, TRANSPORT_PATH } from "@/lib/despatch-guides";

export const metadata: Metadata = { title: "Guías" };

export default function DespatchGuidesPage() {
  return (
    <>
      <PageHeader
        title="Guías"
        description="Guías de remisión para trasladar mercadería."
        actions={
          <>
            <Link href={TRANSPORT_PATH} className={buttonVariants({ variant: "outline", size: "lg" })}>
              Transporte
            </Link>
            <Link href={NEW_GUIDE_PATH} className={buttonVariants({ size: "lg" })}>
              Emitir guía
            </Link>
          </>
        }
      />
      <EmptyState title="La lista todavía no está disponible" description="Ya puedes emitir guías." />
    </>
  );
}
