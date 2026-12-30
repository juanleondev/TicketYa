import type { Metadata } from "next";
import { PageHeader } from "@/components/common";
import { SunatSettings } from "@/components/settings/sunat-settings";
import { SendingPause } from "@/components/sunat/sending-pause";

export const metadata: Metadata = { title: "Conexión con SUNAT" };

export default function SunatPage() {
  return (
    <>
      <PageHeader
        title="Conexión con SUNAT"
        description="El certificado que firma tus comprobantes y el usuario SOL que los envía."
      />
      <SendingPause />
      <SunatSettings />
    </>
  );
}
