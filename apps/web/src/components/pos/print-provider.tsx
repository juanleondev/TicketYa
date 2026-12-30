"use client";

import { createContext, type ReactNode, use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import type { LocalCashMovement, LocalSaleNote } from "@/lib/local-db";
import { buildCashVoucherData, type CashVoucherData } from "@/lib/pos/cash";
import type { PrintableDocument } from "@/lib/pos/document-print";
import { buildDocumentTicket, type DocumentTicketData } from "@/lib/pos/document-ticket";
import { useBootstrap, useLogoDataUrl } from "@/lib/pos/hooks";
import { buildTicketData, type TicketData } from "@/lib/pos/ticket";
import { CashVoucher } from "./cash-voucher";
import { DocumentTicket } from "./document-ticket";
import { Ticket } from "./ticket";

/** `onOpened` runs when the print dialog opens, which the browser may not allow. */
type PrintNote = (note: LocalSaleNote, onOpened?: () => void) => void;
type PrintCashMovement = (movement: LocalCashMovement) => void;
/** The boleta or factura of a sale. */
type PrintDocument = (document: PrintableDocument, note: LocalSaleNote, onOpened?: () => void) => void;

interface Printers {
  printNote: PrintNote;
  printCashMovement: PrintCashMovement;
  printDocument: PrintDocument;
  /** Another paper is coming out, so one that nobody asked for now has to wait. */
  isPrinting: () => boolean;
}

type PrintContent =
  | { kind: "note"; ticket: TicketData }
  | { kind: "cash"; voucher: CashVoucherData }
  | { kind: "document"; ticket: DocumentTicketData };
type PrintJob = PrintContent & { id: number; onOpened?: () => void };

const PrintContext = createContext<Printers | null>(null);

/**
 * Prints tickets and cash vouchers with `window.print()`. The document is
 * rendered into a portal that the print stylesheet (`app/pos/print.css`)
 * shows alone; the logo is a cached data URL, so printing works offline.
 */
export function PrintProvider({ children }: { children: ReactNode }) {
  const bootstrap = useBootstrap();
  const logoDataUrl = useLogoDataUrl();
  const [job, setJob] = useState<PrintJob | null>(null);
  const lastId = useRef(0);
  /** From the order until someone touches the page again: iPads keep the dialog open, and draw the page again for it. */
  const printing = useRef(false);
  const start = useCallback((content: PrintContent, onOpened?: () => void) => {
    printing.current = true;
    setJob({ ...content, id: ++lastId.current, onOpened });
  }, []);
  const isPrinting = useCallback(() => printing.current, []);
  const areaRef = useRef<HTMLDivElement>(null);

  const contextFor = useCallback(
    (record: { storeId: string }) => {
      if (!bootstrap) {
        toast.error("Aún no hay datos del negocio para imprimir.");
        return null;
      }
      // Reprints of a register activated here before, in another store, must not show this store's address.
      const store = record.storeId === bootstrap.store.id ? bootstrap.store : null;
      return { settings: bootstrap.settings, store, logoDataUrl };
    },
    [bootstrap, logoDataUrl],
  );

  const printNote = useCallback<PrintNote>(
    (note, onOpened) => {
      const ticketContext = contextFor(note);
      if (!ticketContext) return;
      const ticket = buildTicketData(note, ticketContext);
      start({ kind: "note", ticket }, onOpened);
    },
    [contextFor, start],
  );

  const printCashMovement = useCallback<PrintCashMovement>(
    (movement) => {
      const ticketContext = contextFor(movement);
      if (!ticketContext) return;
      // Movements recorded while activated for another register keep that register out of the voucher.
      const registerName = bootstrap?.register.id === movement.registerId ? bootstrap.register.name : null;
      const voucher = buildCashVoucherData(movement, { ...ticketContext, registerName });
      start({ kind: "cash", voucher });
    },
    [contextFor, bootstrap, start],
  );

  const printDocument = useCallback<PrintDocument>(
    (document, note, onOpened) => {
      const ticketContext = contextFor(note);
      if (!ticketContext) return;
      const ticket = buildDocumentTicket(document, note, ticketContext);
      start({ kind: "document", ticket }, onOpened);
    },
    [contextFor, start],
  );

  useEffect(() => {
    if (!job) return;
    let cancelled = false;
    // Safari does not open it long after a touch, or asks first. Only an open dialog counts.
    const opened = () => job.onOpened?.();
    const release = () => {
      printing.current = false;
    };
    // Wait for the logo so it is not missing from the first print.
    const images = [...(areaRef.current?.querySelectorAll("img") ?? [])];
    Promise.all(images.map((image) => image.decode().catch(() => undefined))).then(() => {
      if (cancelled) return;
      window.addEventListener("beforeprint", opened, { once: true });
      window.print();
      window.addEventListener("pointerdown", release, true);
      window.addEventListener("keydown", release, true);
    });
    return () => {
      cancelled = true;
      window.removeEventListener("beforeprint", opened);
      window.removeEventListener("pointerdown", release, true);
      window.removeEventListener("keydown", release, true);
    };
  }, [job]);

  const printers = useMemo<Printers>(
    () => ({ printNote, printCashMovement, printDocument, isPrinting }),
    [printNote, printCashMovement, printDocument, isPrinting],
  );

  return (
    <PrintContext value={printers}>
      {children}
      {job &&
        createPortal(
          <div className="pos-print-area" ref={areaRef}>
            {job.kind === "note" && <Ticket key={job.id} data={job.ticket} />}
            {job.kind === "cash" && <CashVoucher key={job.id} data={job.voucher} />}
            {job.kind === "document" && <DocumentTicket key={job.id} data={job.ticket} />}
          </div>,
          document.body,
        )}
    </PrintContext>
  );
}

function usePrinters(): Printers {
  const printers = use(PrintContext);
  if (!printers) throw new Error("Printing must be used inside <PrintProvider>");
  return printers;
}

export function usePrintNote(): PrintNote {
  return usePrinters().printNote;
}

export function usePrintDocument(): PrintDocument {
  return usePrinters().printDocument;
}

export function usePrintCashMovement(): PrintCashMovement {
  return usePrinters().printCashMovement;
}

export function useIsPrinting(): () => boolean {
  return usePrinters().isPrinting;
}
