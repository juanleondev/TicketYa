"use client";

import { createContext, type ReactNode, use, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import type { LocalSaleNote } from "@/lib/local-db";
import { useBootstrap, useLogoDataUrl } from "@/lib/pos/hooks";
import { buildTicketData, type TicketData } from "@/lib/pos/ticket";
import { Ticket } from "./ticket";

type PrintNote = (note: LocalSaleNote) => void;

const PrintContext = createContext<PrintNote | null>(null);

/**
 * Prints tickets with `window.print()`. The ticket is rendered into a
 * portal that the print stylesheet (`app/pos/print.css`) shows alone; the
 * logo is a cached data URL, so printing works offline.
 */
export function PrintProvider({ children }: { children: ReactNode }) {
  const bootstrap = useBootstrap();
  const logoDataUrl = useLogoDataUrl();
  const [job, setJob] = useState<{ id: number; ticket: TicketData } | null>(null);
  const areaRef = useRef<HTMLDivElement>(null);

  const print = useCallback<PrintNote>(
    (note) => {
      if (!bootstrap) {
        toast.error("Aún no hay datos del negocio para imprimir el ticket.");
        return;
      }
      const ticket = buildTicketData(note, {
        settings: bootstrap.settings,
        storeAddress: bootstrap.store.address,
        logoDataUrl,
      });
      setJob((previous) => ({ id: (previous?.id ?? 0) + 1, ticket }));
    },
    [bootstrap, logoDataUrl],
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

  return (
    <PrintContext value={print}>
      {children}
      {job &&
        createPortal(
          <div className="pos-print-area" ref={areaRef}>
            <Ticket key={job.id} data={job.ticket} />
          </div>,
          document.body,
        )}
    </PrintContext>
  );
}

export function usePrintNote(): PrintNote {
  const print = use(PrintContext);
  if (!print) throw new Error("usePrintNote must be used inside <PrintProvider>");
  return print;
}
