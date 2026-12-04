"use client";

import { createContext, type ReactNode, use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import type { LocalCashMovement, LocalSaleNote } from "@/lib/local-db";
import { buildCashVoucherData, type CashVoucherData } from "@/lib/pos/cash";
import { useBootstrap, useLogoDataUrl } from "@/lib/pos/hooks";
import { buildTicketData, type TicketData } from "@/lib/pos/ticket";
import { CashVoucher } from "./cash-voucher";
import { Ticket } from "./ticket";

type PrintNote = (note: LocalSaleNote) => void;
type PrintCashMovement = (movement: LocalCashMovement) => void;

interface Printers {
  printNote: PrintNote;
  printCashMovement: PrintCashMovement;
}

type PrintJob = { id: number } & ({ kind: "note"; ticket: TicketData } | { kind: "cash"; voucher: CashVoucherData });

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
  const areaRef = useRef<HTMLDivElement>(null);

  const context = useCallback(() => {
    if (!bootstrap) {
      toast.error("Aún no hay datos del negocio para imprimir.");
      return null;
    }
    return { settings: bootstrap.settings, storeAddress: bootstrap.store.address, logoDataUrl };
  }, [bootstrap, logoDataUrl]);

  const printNote = useCallback<PrintNote>(
    (note) => {
      const ticketContext = context();
      if (!ticketContext) return;
      const ticket = buildTicketData(note, ticketContext);
      setJob((previous) => ({ id: (previous?.id ?? 0) + 1, kind: "note", ticket }));
    },
    [context],
  );

  const printCashMovement = useCallback<PrintCashMovement>(
    (movement) => {
      const ticketContext = context();
      if (!ticketContext) return;
      // Movements recorded while activated for another register keep that register out of the voucher.
      const registerName = bootstrap?.register.id === movement.registerId ? bootstrap.register.name : null;
      const voucher = buildCashVoucherData(movement, { ...ticketContext, registerName });
      setJob((previous) => ({ id: (previous?.id ?? 0) + 1, kind: "cash", voucher }));
    },
    [context, bootstrap],
  );

  useEffect(() => {
    if (!job) return;
    let cancelled = false;
    // Wait for the logo so it is not missing from the first print.
    const images = [...(areaRef.current?.querySelectorAll("img") ?? [])];
    Promise.all(images.map((image) => image.decode().catch(() => undefined))).then(() => {
      if (!cancelled) window.print();
    });
    return () => {
      cancelled = true;
    };
  }, [job]);

  const printers = useMemo<Printers>(() => ({ printNote, printCashMovement }), [printNote, printCashMovement]);

  return (
    <PrintContext value={printers}>
      {children}
      {job &&
        createPortal(
          <div className="pos-print-area" ref={areaRef}>
            {job.kind === "note" ? (
              <Ticket key={job.id} data={job.ticket} />
            ) : (
              <CashVoucher key={job.id} data={job.voucher} />
            )}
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

export function usePrintCashMovement(): PrintCashMovement {
  return usePrinters().printCashMovement;
}
