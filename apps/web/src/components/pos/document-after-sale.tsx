"use client";

import { CircleAlert, CircleCheck, Clock, LoaderCircle, Printer, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { LocalSaleNote } from "@/lib/local-db";
import { documentLabel } from "@/lib/pos/document";
import { askDocument, type PrintableDocument, waitForDocument } from "@/lib/pos/document-print";
import { documentNumber } from "@/lib/pos/document-ticket";
import { usePrintDocument, usePrintNote } from "./print-provider";

/** A sale that was just made, with the boleta or factura that its customer waits for. */
export type SaleWithDocument = LocalSaleNote & { requestedDocument: NonNullable<LocalSaleNote["requestedDocument"]> };

type State =
  | { step: "waiting" }
  | { step: "ready"; document: PrintableDocument; printed: boolean }
  | { step: "late" }
  | { step: "refused"; reason: string };

/**
 * Waits a few seconds for the document of the last sale and prints it. It covers nothing: the seller may start the
 * next sale at any moment, and then the paper waits for a tap instead of opening the print dialog in the middle of it.
 */
export function DocumentAfterSale({
  note,
  sellerId,
  busy,
  onClose,
}: {
  note: SaleWithDocument;
  sellerId: string;
  /** The next sale already started. */
  busy: boolean;
  onClose: () => void;
}) {
  const printDocument = usePrintDocument();
  const printNote = usePrintNote();
  const [state, setState] = useState<State>({ step: "waiting" });
  const [attempt, setAttempt] = useState(0);
  const latest = useRef({ busy, printDocument });
  latest.current = { busy, printDocument };
  const name = note.requestedDocument;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` starts it again.
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setState({ step: "waiting" });
    void waitForDocument(() => askDocument(note.id, sellerId, signal), signal).then((answer) => {
      if (signal.aborted) return;
      if (!answer) return setState({ step: "late" });
      if (answer.status === "refused") return setState({ step: "refused", reason: answer.reason });
      const printed = !latest.current.busy;
      if (printed) latest.current.printDocument(answer.document, note);
      setState({ step: "ready", document: answer.document, printed });
    });
    return () => controller.abort();
  }, [note, sellerId, attempt]);

  const print = useCallback(
    (document: PrintableDocument) => {
      printDocument(document, note);
      setState({ step: "ready", document, printed: true });
    },
    [printDocument, note],
  );

  return (
    <section
      aria-label="Comprobante de la última venta"
      className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-3 shadow-sm"
    >
      <div role="status" className="flex min-w-0 flex-1 basis-64 items-start gap-3">
        <StateIcon step={state.step} />
        <div className="min-w-0">
          {state.step === "waiting" && (
            <>
              <p className="font-medium">Preparando la {name}…</p>
              <p className="text-muted-foreground text-sm">Puedes seguir vendiendo mientras tanto.</p>
            </>
          )}
          {state.step === "ready" && (
            <>
              <p className="font-medium">
                {documentLabel(note.requestedDocument)} {documentNumber(state.document)} lista
              </p>
              <p className="text-muted-foreground text-sm">
                {state.printed ? "Enviada a la impresora." : "Imprímela cuando quieras."}
              </p>
            </>
          )}
          {state.step === "late" && (
            <>
              <p className="font-medium">La {name} todavía no está lista</p>
              <p className="text-muted-foreground text-sm">Podrás imprimirla después desde Historial.</p>
            </>
          )}
          {state.step === "refused" && (
            <>
              <p className="font-medium">La {name} no se puede imprimir</p>
              <p className="break-words text-muted-foreground text-sm">{state.reason}</p>
            </>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {state.step === "ready" ? (
          <Button
            variant={state.printed ? "outline" : "default"}
            className="h-11 px-4"
            onClick={() => print(state.document)}
          >
            <Printer aria-hidden />
            {state.printed ? "Imprimir otra vez" : `Imprimir ${name}`}
          </Button>
        ) : (
          <Button variant="outline" className="h-11 px-4" onClick={() => printNote(note)}>
            <Printer aria-hidden />
            Imprimir nota
          </Button>
        )}
        {state.step === "late" && (
          <Button className="h-11 px-4" onClick={() => setAttempt((current) => current + 1)}>
            Intentar de nuevo
          </Button>
        )}
        <Button variant="ghost" size="icon-lg" className="size-11" onClick={onClose} aria-label="Cerrar">
          <X />
        </Button>
      </div>
    </section>
  );
}

function StateIcon({ step }: { step: State["step"] }) {
  if (step === "waiting") return <LoaderCircle className="mt-0.5 size-5 animate-spin text-primary" aria-hidden />;
  if (step === "ready") return <CircleCheck className="mt-0.5 size-5 text-success" aria-hidden />;
  if (step === "late") return <Clock className="mt-0.5 size-5 text-warning" aria-hidden />;
  return <CircleAlert className="mt-0.5 size-5 text-destructive" aria-hidden />;
}
