"use client";

import { Printer } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { askDocument } from "@/lib/pos/document-print";
import { runSync } from "@/lib/pos/sync-engine";
import type { SaleWithDocument } from "./document-after-sale";
import { usePosSession } from "./pos-context";
import { usePrintDocument } from "./print-provider";

/** Prints the boleta or factura of a sale of the history. It comes from the ERP, so it needs connection. */
export function PrintDocumentButton({ note }: { note: SaleWithDocument }) {
  const { seller } = usePosSession();
  const printDocument = usePrintDocument();
  const [asking, setAsking] = useState(false);
  const name = note.requestedDocument;

  async function print() {
    if (!seller) return;
    setAsking(true);
    // One that was not sent has no document: send it first.
    if (note.syncStatus === "pending") await runSync();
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
