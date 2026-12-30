import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/common";
import { SunatSettings } from "@/components/settings/sunat-settings";
import { SendingPause } from "@/components/sunat/sending-pause";
import { buttonVariants } from "@/components/ui/button";

export const metadata: Metadata = { title: "Conexión con SUNAT" };

export default function SunatPage() {
  return (
    <>
      <PageHeader
        title="Conexión con SUNAT"
        description="El certificado que firma tus comprobantes y el usuario SOL que los envía."
        actions={
          <Link
            href="/sales/attention/days"
            className={buttonVariants({ variant: "outline", size: "lg", className: "h-11 lg:h-9" })}
          >
            Emitidos y aceptados por día
          </Link>
        }
      />
      <SendingPause />
      <SunatSettings />
    </>
  );
}
