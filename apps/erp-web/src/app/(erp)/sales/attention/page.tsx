import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/common";
import { AttentionList } from "@/components/sunat/attention-list";
import { buttonVariants } from "@/components/ui/button";

export const metadata: Metadata = { title: "Comprobantes por revisar" };

export default function AttentionPage() {
  return (
    <>
      <PageHeader
        title="Comprobantes por revisar"
        description="Los que SUNAT todavía no acepta, del más urgente al menos urgente."
        actions={
          <Link
            href="/sales/attention/days"
            className={buttonVariants({ variant: "outline", size: "lg", className: "h-11 lg:h-9" })}
          >
            Emitidos y aceptados por día
          </Link>
        }
      />
      <AttentionList />
    </>
  );
}
