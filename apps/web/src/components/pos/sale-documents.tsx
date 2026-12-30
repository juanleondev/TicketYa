"use client";

import { createContext, type ReactNode, use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LocalSaleNote } from "@/lib/local-db";
import { askDocument, type PrintableDocument, waitForDocument } from "@/lib/pos/document-print";
import { usePosSession } from "./pos-context";
import { usePrintDocument, usePrintNote } from "./print-provider";

/** A sale whose customer asked for a boleta or factura. */
export type SaleWithDocument = LocalSaleNote & { requestedDocument: NonNullable<LocalSaleNote["requestedDocument"]> };

/** `late`: it did not come in time. `refused`: it will not come until someone looks at it. */
type Step =
  | { step: "waiting" | "late" }
  | { step: "refused"; reason: string }
  | { step: "ready"; document: PrintableDocument; printed: boolean };
export type SaleDocument = Step & {
  note: SaleWithDocument;
  sellerId: string;
  /** The customer already has the sale note on paper. */
  notePrinted: boolean;
};

interface SaleDocuments {
  /** Newest first. */
  documents: SaleDocument[];
  /** Waits a few seconds for the document of a sale that was just made. */
  add: (note: SaleWithDocument, sellerId: string) => void;
  /** Another sale was made: what its customer already has on paper is no longer shown. */
  clearPrinted: () => void;
  retry: (noteId: string) => void;
  print: (noteId: string) => void;
  printNote: (noteId: string) => void;
  close: (noteId: string) => void;
  /** The sale screen says when its seller is in the middle of something that the cart does not show yet. */
  setBusy: (busy: boolean) => void;
}

const SaleDocumentsContext = createContext<SaleDocuments | null>(null);

const DIALOG_CLOSE_MS = 500;

const hasPaper = (entry: SaleDocument) =>
  entry.step === "ready" ? entry.printed : entry.step !== "waiting" && entry.notePrinted;

/** Opening the print dialog now would take away what they type or scan. */
function isTyping(): boolean {
  const field = document.activeElement;
  const typed = field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field.value : "";
  return typed !== "" || document.querySelector('[role="dialog"], [role="alertdialog"]') !== null;
}

/**
 * The boletas and facturas of the last sales, from the sale until they are printed. It stays when the seller goes to
 * another screen or locks the register. The customer always leaves with a paper: when the document does not come, the
 * sale note is printed. In the middle of the next sale nothing is printed by itself: it waits for a tap.
 */
export function SaleDocumentsProvider({ children }: { children: ReactNode }) {
  const { cart } = usePosSession();
  const printDocument = usePrintDocument();
  const printSaleNote = usePrintNote();
  const [documents, setDocuments] = useState<SaleDocument[]>([]);
  const current = useRef<SaleDocument[]>([]);
  const waits = useRef(new Map<string, AbortController>());
  const busy = useRef(false);
  const latest = useRef({ cart, printDocument, printSaleNote });
  latest.current = { cart, printDocument, printSaleNote };

  useEffect(() => {
    const all = waits.current;
    return () => {
      for (const controller of all.values()) controller.abort();
      all.clear();
    };
  }, []);

  const save = useCallback((next: SaleDocument[]) => {
    current.current = next;
    setDocuments(next);
  }, []);
  const find = useCallback((id: string) => current.current.find(({ note }) => note.id === id), []);
  const replace = useCallback(
    (entry: SaleDocument) => save(current.current.map((other) => (other.note.id === entry.note.id ? entry : other))),
    [save],
  );

  const wait = useCallback(
    async (id: string) => {
      const start = find(id);
      if (!start) return;
      const { note, sellerId } = start;
      waits.current.get(id)?.abort();
      const controller = new AbortController();
      waits.current.set(id, controller);
      const { signal } = controller;
      replace({ note, sellerId, notePrinted: start.notePrinted, step: "waiting" });
      const isFree = () => !busy.current && latest.current.cart.items.length === 0 && !isTyping();
      const answer = await waitForDocument(() => askDocument(id, sellerId, signal), signal);
      // An answer at once finds the payment dialog still closing.
      if (!isFree()) await new Promise((resolve) => setTimeout(resolve, DIALOG_CLOSE_MS));
      const entry = find(id);
      if (signal.aborted || !entry) return;
      waits.current.delete(id);
      const free = isFree();
      const base = { note, sellerId, notePrinted: entry.notePrinted };
      if (answer?.status === "ready") {
        if (free) latest.current.printDocument(answer.document, note);
        replace({ ...base, step: "ready", document: answer.document, printed: free });
        return;
      }
      if (free && !entry.notePrinted) {
        latest.current.printSaleNote(note);
        base.notePrinted = true;
      }
      replace(answer ? { ...base, step: "refused", reason: answer.reason } : { ...base, step: "late" });
    },
    [find, replace],
  );

  const value = useMemo<SaleDocuments>(
    () => ({
      documents,
      add(note, sellerId) {
        const others = current.current.filter((entry) => !hasPaper(entry));
        save([{ note, sellerId, notePrinted: false, step: "waiting" }, ...others]);
        void wait(note.id);
      },
      clearPrinted: () => save(current.current.filter((entry) => !hasPaper(entry))),
      retry: (id) => void wait(id),
      print(id) {
        const entry = find(id);
        if (entry?.step !== "ready") return;
        printDocument(entry.document, entry.note);
        replace({ ...entry, printed: true });
      },
      printNote(id) {
        const entry = find(id);
        if (!entry) return;
        printSaleNote(entry.note);
        replace({ ...entry, notePrinted: true });
      },
      close(id) {
        waits.current.get(id)?.abort();
        waits.current.delete(id);
        save(current.current.filter(({ note }) => note.id !== id));
      },
      setBusy(next) {
        busy.current = next;
      },
    }),
    [documents, find, printDocument, printSaleNote, replace, save, wait],
  );
  return <SaleDocumentsContext value={value}>{children}</SaleDocumentsContext>;
}

export function useSaleDocuments(): SaleDocuments {
  const value = use(SaleDocumentsContext);
  if (!value) throw new Error("useSaleDocuments must be used inside <SaleDocumentsProvider>");
  return value;
}
