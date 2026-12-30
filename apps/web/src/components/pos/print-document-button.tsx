"use client";

import { Printer } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useDeviceRegistration } from "@/lib/device";
import { askDocument, type PrintableDocument, sendNoteFirst } from "@/lib/pos/document-print";
import { useBootstrap } from "@/lib/pos/hooks";
import { usePosSession } from "./pos-context";
import { useIsPrinting, usePrintDocument } from "./print-provider";
import { isTyping, type SaleWithDocument, useSaleDocuments } from "./sale-documents";

/** Prints the boleta or factura of a sale of the history. It comes from the ERP, so it needs connection. */
export function PrintDocumentButton({
  note,
  type: name,
}: {
  note: SaleWithDocument;
  /** What the ERP issued, which can be other than what was asked for. */
  type: SaleWithDocument["requestedDocument"];
}) {
  const device = useDeviceRegistration();
  const { seller } = usePosSession();
  const printDocument = usePrintDocument();
  const isPrinting = useIsPrinting();
  const { offer, close } = useSaleDocuments();
  const hasErp = Boolean(useBootstrap()?.documents);
  const [asking, setAsking] = useState(false);
  /** Arrived, but the print dialog has not opened: browsers may want one more touch. */
  const [ready, setReady] = useState<PrintableDocument | null>(null);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const open = (document: PrintableDocument) =>
    printDocument(document, note, () => {
      setReady(null);
      // Nor does Vender offer it any more.
      close(note.id);
    });

  async function print() {
    if (ready) {
      open(ready);
      return;
    }
    if (device && device.registerId !== note.registerId) {
      toast.error(`Es de otra caja. Para imprimir su ${name}, un administrador debe activar esa caja en este equipo.`);
      return;
    }
    if (!seller) {
      toast.error(`Para imprimir la ${name}, ingresa tu PIN en Vender.`);
      return;
    }
    setAsking(true);
    const screen = window.location.pathname;
    if (note.syncStatus === "pending") await sendNoteFirst(note.id);
    const answer = await askDocument(note.id, seller.id);
    setAsking(false);
    if (answer.status === "ready") {
      const canOpen = !isPrinting() && !isTyping();
      if (here.current) setReady(answer.document);
      else {
        offer(note, seller.id, answer.document);
        // They may be in the next sale by now.
        if (window.location.pathname !== screen) return;
        // Still here: only the filter of the list took the row away, as the note is no longer pending.
        toast.info(`La ${name} está lista. Si no se imprime, la encuentras en Vender.`);
      }
      if (canOpen) open(answer.document);
    } else if (answer.status === "refused") toast.error(answer.reason);
    else if (answer.status === "pending") toast.info(`La ${name} todavía no está lista. Inténtalo en un momento.`);
    else if (answer.status === "offline") toast.error(`Para imprimir la ${name} necesitas conexión.`);
    else toast.error(`El ERP no respondió. La ${name} se puede imprimir más tarde.`);
  }

  // Without it no document will ever come.
  if (!hasErp) return null;
  return (
    <Button className="h-11 px-4" onClick={() => void print()} disabled={asking}>
      <Printer aria-hidden />
      {asking ? "Buscando…" : ready ? "Imprimir ahora" : `Imprimir ${name}`}
    </Button>
  );
}
