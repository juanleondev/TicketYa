"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SalesDocument } from "@ticketya/erp-api/schemas/sales-documents";
import { PrinterIcon, ReceiptTextIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { logoQuery } from "@/components/company-logo";
import { placesQuery } from "@/components/inventory/places";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { apiErrorMessage, parseResponse } from "@/lib/api";
import { documentNumber } from "@/lib/document-status";
import { fileName, isPrintable } from "@/lib/printed-document";
import { hasOpenVoid } from "@/lib/sales-void";
import { deliveriesQuery } from "./deliveries";
import { type Paper, PrintedDocument } from "./printed-document";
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

/** Loose sheets say which document they belong to. */
const a4 = (number: string) =>
  `@page { size: A4; margin: 12mm; @bottom-right { content: "${number} · Página " counter(page) " de " counter(pages); font: 8pt sans-serif } }`;
const PX_PER_MM = 96 / 25.4;

/**
 * Puts it alone on the paper (`.print-job` in globals.css) and opens the dialog. It goes away when they touch the page
 * again, not on `afterprint`: iPads fire that with the dialog still open, and draw the page again for the paper. Some
 * browsers never fire it.
 */
function PrintJob({
  name,
  number,
  paper,
  onDone,
  children,
}: {
  /** Of the PDF. */
  name: string;
  number: string;
  paper: Paper;
  onDone: () => void;
  children: ReactNode;
}) {
  const area = useRef<HTMLDivElement>(null);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    let title: string | null = null;
    let cancelled = false;
    const page = window.document.createElement("style");
    const finish = () => done.current();
    const print = async () => {
      const element = area.current;
      if (!element) return;
      const images = [...element.querySelectorAll("img")].map((image) => image.decode().catch(() => undefined));
      await Promise.all([...images, window.document.fonts.ready]);
      if (cancelled) return;
      // A roll has no length of its own: one page as long as the ticket, or it is cut in several.
      const length = Math.ceil(element.getBoundingClientRect().height / PX_PER_MM) + 4;
      page.textContent = paper === "a4" ? a4(number) : `@page { size: 80mm ${length}mm; margin: 0 }`;
      window.document.head.appendChild(page);
      title = window.document.title;
      window.document.title = name;
      try {
        window.print();
      } finally {
        window.addEventListener("pointerdown", finish, true);
        window.addEventListener("keydown", finish, true);
      }
    };
    print();
    return () => {
      cancelled = true;
      window.removeEventListener("pointerdown", finish, true);
      window.removeEventListener("keydown", finish, true);
      page.remove();
      if (title !== null) window.document.title = title;
    };
  }, [name, number, paper]);
  return createPortal(
    <div ref={area} aria-hidden className="print-job">
      {children}
    </div>,
    window.document.body,
  );
}
