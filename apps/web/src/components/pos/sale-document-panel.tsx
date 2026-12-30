"use client";

import { formatSaleNoteNumber } from "@ticketya/shared";
import { CircleAlert, CircleCheck, Clock, LoaderCircle, Printer, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { documentLabel } from "@/lib/pos/document";
import { documentNumber } from "@/lib/pos/document-ticket";
import { type SaleDocument, useSaleDocuments } from "./sale-documents";

/**
 * How the boletas and facturas of the last sales are going. It covers nothing: the next sale can start at any moment.
 * `onDone` runs after every tap, to give the focus back to the search: a scanner ends with Enter, which would press the
 * same button again.
 */
export function SaleDocumentPanels({ onDone }: { onDone: () => void }) {
  const { documents } = useSaleDocuments();
  return documents.map((entry) => <SaleDocumentPanel key={entry.note.id} entry={entry} onDone={onDone} />);
}

function SaleDocumentPanel({ entry, onDone }: { entry: SaleDocument; onDone: () => void }) {
  const { retry, print, printNote, close } = useSaleDocuments();
  const { id, series, number, requestedDocument: name } = entry.note;
  const act = (action: (noteId: string) => void) => () => {
    action(id);
    onDone();
  };
  const [title, detail] = textsOf(entry, name);

  return (
    <section
      aria-label={`Comprobante de la nota ${formatSaleNoteNumber(series, number)}`}
      className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-3 shadow-sm"
    >
      <div role="status" className="flex min-w-0 flex-1 basis-64 items-start gap-3">
        <StateIcon step={entry.step} />
        <div className="min-w-0">
          <p className="font-medium">{title}</p>
          <p className="break-words text-muted-foreground text-sm">{detail}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {entry.step === "ready" ? (
          <Button
            variant={entry.printed ? "outline" : "default"}
            className="h-11 px-4"
            onClick={act(print)}
            disabled={entry.asking}
          >
            <Printer aria-hidden />
            {entry.asking ? "Buscando…" : entry.printed ? "Imprimir otra vez" : `Imprimir ${entry.issued.type}`}
          </Button>
        ) : (
          <Button variant="outline" className="h-11 px-4" onClick={act(printNote)}>
            <Printer aria-hidden />
            {entry.notePrinted ? "Reimprimir nota" : "Imprimir nota"}
          </Button>
        )}
        {entry.step === "late" && (
          <Button className="h-11 px-4" onClick={act(retry)}>
            Intentar de nuevo
          </Button>
        )}
        <Button variant="ghost" size="icon-lg" className="size-11" onClick={act(close)} aria-label="Cerrar">
          <X />
        </Button>
      </div>
    </section>
  );
}

function textsOf(entry: SaleDocument, name: string): [title: string, detail: string] {
  switch (entry.step) {
    case "waiting":
      return [`Preparando la ${name}…`, "Puedes seguir vendiendo mientras tanto."];
    case "ready":
      return [
        // What the ERP issued, which someone may have changed.
        `${documentLabel(entry.issued.type)} ${documentNumber(entry.issued)} lista`,
        entry.printed ? "Enviada a la impresora." : "Imprímela cuando quieras.",
      ];
    case "late":
      return [
        `La ${name} todavía no está lista`,
        `${entry.notePrinted ? "Se imprimió la nota. " : ""}Podrás imprimir la ${name} después desde Historial.`,
      ];
    case "refused":
      return [`La ${name} no se puede imprimir`, `${entry.reason}${entry.notePrinted ? " Se imprimió la nota." : ""}`];
  }
}

function StateIcon({ step }: { step: SaleDocument["step"] }) {
  if (step === "waiting") return <LoaderCircle className="mt-0.5 size-5 animate-spin text-primary" aria-hidden />;
  if (step === "ready") return <CircleCheck className="mt-0.5 size-5 text-success" aria-hidden />;
  if (step === "late") return <Clock className="mt-0.5 size-5 text-warning" aria-hidden />;
  return <CircleAlert className="mt-0.5 size-5 text-destructive" aria-hidden />;
}
