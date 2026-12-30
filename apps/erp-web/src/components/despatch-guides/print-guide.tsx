"use client";

import { useQuery } from "@tanstack/react-query";
import type { DespatchGuide } from "@ticketya/erp-api/schemas/despatch-guides";
import { PrinterIcon, ReceiptTextIcon } from "lucide-react";
import { useState } from "react";
import { logoQuery } from "@/components/company-logo";
import { placesQuery } from "@/components/inventory/places";
import { PrintJob } from "@/components/sales/print-job";
import type { Paper } from "@/components/sales/printed-document";
import { useWorkspace } from "@/components/shell/workspace";
import { DOCUMENT_SENDING_KEY } from "@/components/sunat/use-attention";
import { Button } from "@/components/ui/button";
import { apiErrorMessage, parseResponse } from "@/lib/api";
import { documentNumber } from "@/lib/document-status";
import { guideFileName } from "@/lib/guides";
import { PrintedGuide } from "./printed-guide";

/** Prints a guide that SUNAT accepted, or saves it as a PDF. Before that it has no QR, and the goods may not leave. */
export function PrintGuide({ guide }: { guide: DespatchGuide }) {
  const { api, company } = useWorkspace();
  const accepted = guide.status === "accepted";
  const places = useQuery(placesQuery(api));
  const logo = useQuery(logoQuery(api, company?.logoId ?? null));
  const sending = useQuery({
    // The same one as in `GuideSending`.
    queryKey: [...DOCUMENT_SENDING_KEY, guide.id, guide.status],
    queryFn: async () =>
      (await parseResponse(api["despatch-guides"][":id"].sending.$get({ param: { id: guide.id } }))).sending,
    enabled: accepted,
  });
  const [paper, setPaper] = useState<Paper | null>(null);
  if (!accepted) return null;
  // Never without its QR just because it could not be read.
  if (sending.isError && !sending.data) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-destructive text-sm">
        No se puede imprimir. {apiErrorMessage(sending.error)}
        <Button variant="outline" className="h-11 lg:h-8" onClick={() => sending.refetch()}>
          Reintentar
        </Button>
      </div>
    );
  }
  // SUNAT only lets the goods move for whoever has its answer, so a paper would say more than what is true.
  if (sending.data && !sending.data.files.cdr) {
    return (
      <p role="alert" className="w-full max-w-prose text-destructive text-sm">
        No se puede imprimir: SUNAT aceptó la guía, pero no tenemos su constancia (CDR). Los productos no pueden salir
        sin ella. Pide a tu contador que la consiga en SUNAT.
      </p>
    );
  }
  const waiting = !sending.data || places.isLoading || logo.isLoading;
  return (
    <>
      <Button variant="outline" className="h-11 lg:h-8" disabled={waiting} onClick={() => setPaper("a4")}>
        <PrinterIcon /> Imprimir A4 o guardar PDF
      </Button>
      <Button variant="outline" className="h-11 lg:h-8" disabled={waiting} onClick={() => setPaper("80mm")}>
        <ReceiptTextIcon /> Imprimir en 80 mm
      </Button>
      {paper && sending.data ? (
        <PrintJob
          name={guideFileName(guide)}
          number={documentNumber(guide)}
          paper={paper}
          onDone={() => setPaper(null)}
        >
          <PrintedGuide
            guide={guide}
            qr={sending.data.qr}
            paper={paper}
            logo={logo.data}
            phone={places.data?.branches.find(({ id }) => id === guide.branchId)?.phone}
          />
        </PrintJob>
      ) : null}
    </>
  );
}
