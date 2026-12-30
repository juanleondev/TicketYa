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

type PrintNote = (note: LocalSaleNote) => void;
type PrintCashMovement = (movement: LocalCashMovement) => void;
/** The boleta or factura of a sale. */
type PrintDocument = (document: PrintableDocument, note: LocalSaleNote) => void;

interface Printers {
  printNote: PrintNote;
  printCashMovement: PrintCashMovement;
  printDocument: PrintDocument;
}

type PrintContent =
  | { kind: "note"; ticket: TicketData }
  | { kind: "cash"; voucher: CashVoucherData }
  | { kind: "document"; ticket: DocumentTicketData };
type PrintJob = PrintContent & { id: number; printed?: boolean };

const PrintContext = createContext<Printers | null>(null);

/**
 * Prints tickets and cash vouchers with `window.print()`. The document is
 * rendered into a portal that the print stylesheet (`app/pos/print.css`)
 * shows alone; the logo is a cached data URL, so printing works offline.
 */
export function PrintProvider({ children }: { children: ReactNode }) {
  const bootstrap = useBootstrap();
  const logoDataUrl = useLogoDataUrl();
  /** One after the other. The last one stays: some browsers draw the paper after `print()` returned. */
  const [jobs, setJobs] = useState<PrintJob[]>([]);
  const job = jobs[0];
  const lastId = useRef(0);
  const enqueue = useCallback((content: PrintContent) => {
    const added = { ...content, id: ++lastId.current };
    setJobs((queue) => [...queue.filter(({ printed }) => !printed), added]);
  }, []);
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
    (note) => {
      const ticketContext = contextFor(note);
      if (!ticketContext) return;
      const ticket = buildTicketData(note, ticketContext);
      enqueue({ kind: "note", ticket });
    },
    [contextFor, enqueue],
  );

  const printCashMovement = useCallback<PrintCashMovement>(
    (movement) => {
      const ticketContext = contextFor(movement);
      if (!ticketContext) return;
      // Movements recorded while activated for another register keep that register out of the voucher.
      const registerName = bootstrap?.register.id === movement.registerId ? bootstrap.register.name : null;
      const voucher = buildCashVoucherData(movement, { ...ticketContext, registerName });
      enqueue({ kind: "cash", voucher });
    },
    [contextFor, bootstrap, enqueue],
  );

  const printDocument = useCallback<PrintDocument>(
    (document, note) => {
      const ticketContext = contextFor(note);
      if (!ticketContext) return;
      const ticket = buildDocumentTicket(document, note, ticketContext);
      enqueue({ kind: "document", ticket });
    },
    [contextFor, enqueue],
  );

  useEffect(() => {
    if (!job || job.printed) return;
    let cancelled = false;
    // Wait for the logo so it is not missing from the first print.
    const images = [...(areaRef.current?.querySelectorAll("img") ?? [])];
    Promise.all(images.map((image) => image.decode().catch(() => undefined))).then(() => {
      if (cancelled) return;
      window.print();
      setJobs(([done, ...next]) => (next.length > 0 || !done ? next : [{ ...done, printed: true }]));
    });
    return () => {
      cancelled = true;
    };
  }, [job]);

  const printers = useMemo<Printers>(
    () => ({ printNote, printCashMovement, printDocument }),
    [printNote, printCashMovement, printDocument],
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
