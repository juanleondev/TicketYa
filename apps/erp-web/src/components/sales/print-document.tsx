"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SalesDocument } from "@ticketya/erp-api/schemas/sales-documents";
import { PrinterIcon, ReceiptTextIcon } from "lucide-react";
import { useRef, useState } from "react";
import { logoQuery } from "@/components/company-logo";
import { placesQuery } from "@/components/inventory/places";
import { type Paper, PrintJob } from "@/components/printing/print-job";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { apiErrorMessage, parseResponse } from "@/lib/api";
import { documentNumber } from "@/lib/document-status";
import { fileName, isPrintable } from "@/lib/printed-document";
import { hasOpenVoid } from "@/lib/sales-void";
import { deliveriesQuery } from "./deliveries";
import { PrintedDocument } from "./printed-document";
import { readsSending, useSending } from "./use-sending";
import { useUserNames } from "./user-names";

/** Prints a document, or saves it as a PDF from the same dialog of the browser. */
export function PrintDocument({ document }: { document: SalesDocument }) {
  const { api, session, company } = useWorkspace();
  const places = useQuery(placesQuery(api));
  const logo = useQuery(logoQuery(api, company?.logoId ?? null));
  const users = useUserNames();
  const sending = useSending(document);
  const queryClient = useQueryClient();
  const [paper, setPaper] = useState<Paper | null>(null);
  /** Already saved as given, and waiting for one more touch. */
  const [ready, setReady] = useState<Paper | null>(null);
  const key = useRef<string>(null);
  // Before the paper comes out: one that was given can no longer be voided, so it must never be missing.
  const deliver = useMutation({
    mutationFn: (method: Paper) => {
      // The same one until it is known to be saved: a lost answer must not count as two.
      key.current ??= crypto.randomUUID();
      return parseResponse(
        api["sales-documents"][":id"].deliveries.$post(
          { param: { id: document.id }, json: { method } },
          { headers: { "Idempotency-Key": `${key.current}-${method}` } },
        ),
      );
    },
    onSuccess: (_, method) => {
      key.current = null;
      // Browsers only let a page print just after a touch, and Safari is the strictest.
      if (navigator.userActivation?.isActive === false) setReady(method);
      else setPaper(method);
    },
    // Without waiting for them: whoever is without internet must know now.
    onError: () => {
      queryClient.invalidateQueries({ queryKey: ["sales-document", document.id] });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: deliveriesQuery(api, document.id).queryKey });
    },
  });

  const problem = deliver.error ? (
    <p role="alert" className="w-full text-destructive text-sm">
      No se imprimió. {apiErrorMessage(deliver.error)}
    </p>
  ) : null;
  // What may be voided is not given to anyone: the API refuses it.
  if (!readsSending(session.roles) || hasOpenVoid(document) || !isPrintable(document.status, sending.data?.lastDay))
    return problem;
  // Without the digest of its signature, the paper would lack what SUNAT requires.
  const hash = sending.data?.hash;
  if (!hash) {
    return sending.data ? (
      <p className="self-center text-muted-foreground text-sm">Podrás imprimirlo cuando se prepare su envío a SUNAT.</p>
    ) : null;
  }
  // The logo and the phone are worth a moment, but not leaving the customer without paper.
  const waiting = places.isLoading || logo.isLoading || deliver.isPending;
  const printNow = () => {
    setReady(null);
    setPaper(ready);
  };
  return (
    <>
      {ready ? (
        <Button className="h-11 lg:h-8" onClick={printNow}>
          <PrinterIcon /> Imprimir ahora
        </Button>
      ) : null}
      <Button variant="outline" className="h-11 lg:h-8" disabled={waiting} onClick={() => deliver.mutate("a4")}>
        <PrinterIcon /> Imprimir A4 o guardar PDF
      </Button>
      <Button variant="outline" className="h-11 lg:h-8" disabled={waiting} onClick={() => deliver.mutate("80mm")}>
        <ReceiptTextIcon /> Imprimir en 80 mm
      </Button>
      {problem}
      {paper ? (
        <PrintJob
          name={fileName(document)}
          number={documentNumber(document)}
          paper={paper}
          onDone={() => setPaper(null)}
        >
          <PrintedDocument
            document={document}
            hash={hash}
            paper={paper}
            logo={logo.data}
            phone={places.data?.branches.find(({ id }) => id === document.branchId)?.phone}
            seller={(document.issuedBy && users[document.issuedBy]) || null}
          />
        </PrintJob>
      ) : null}
    </>
  );
}
