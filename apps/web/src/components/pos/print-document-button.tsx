"use client";

import { Printer } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useDeviceRegistration } from "@/lib/device";
import { askDocument, sendNoteFirst } from "@/lib/pos/document-print";
import { usePosSession } from "./pos-context";
import { usePrintDocument } from "./print-provider";
import type { SaleWithDocument } from "./sale-documents";

/** Prints the boleta or factura of a sale of the history. It comes from the ERP, so it needs connection. */
export function PrintDocumentButton({ note }: { note: SaleWithDocument }) {
  const device = useDeviceRegistration();
  const { seller } = usePosSession();
  const printDocument = usePrintDocument();
  const [asking, setAsking] = useState(false);
  const name = note.requestedDocument;

  async function print() {
    if (device && device.registerId !== note.registerId) {
      toast.error(`Es de otra caja. Para imprimir su ${name}, un administrador debe activar esa caja en este equipo.`);
      return;
    }
    if (!seller) {
      toast.error(`Para imprimir la ${name}, ingresa tu PIN en Vender.`);
      return;
    }
    setAsking(true);
    if (note.syncStatus === "pending") await sendNoteFirst(note.id);
    const answer = await askDocument(note.id, seller.id);
    setAsking(false);
    if (answer.status === "ready") printDocument(answer.document, note);
    else if (answer.status === "refused") toast.error(answer.reason);
    else if (answer.status === "pending") toast.info(`La ${name} todavía no está lista. Inténtalo en un momento.`);
    else if (answer.status === "offline") toast.error(`Para imprimir la ${name} necesitas conexión.`);
    else toast.error(`El ERP no respondió. La ${name} se puede imprimir más tarde.`);
  }

  return (
    <Button className="h-11 px-4" onClick={() => void print()} disabled={asking}>
      <Printer aria-hidden />
      {asking ? "Buscando…" : `Imprimir ${name}`}
    </Button>
  );
}
