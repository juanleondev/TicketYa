"use client";

import { createContext, type ReactNode, use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { LocalSaleNote } from "@/lib/local-db";
import { askDocument, type PrintableDocument, waitForDocument } from "@/lib/pos/document-print";
import { usePosSession } from "./pos-context";
import { useIsPrinting, usePrintDocument, usePrintNote } from "./print-provider";

/** A sale whose customer asked for a boleta or factura. */
export type SaleWithDocument = LocalSaleNote & { requestedDocument: NonNullable<LocalSaleNote["requestedDocument"]> };

/** `late`: it did not come in time. `refused`: it will not come until someone looks at it. */
type Step =
  | { step: "waiting" | "late" }
  | { step: "refused"; reason: string }
  | {
      step: "ready";
      issued: Pick<PrintableDocument, "type" | "series" | "number">;
      /** Null until someone prints it: having it counts as given to the customer. */
      document: PrintableDocument | null;
      printed: boolean;
      asking?: boolean;
    };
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
  /** A document asked for in the history that arrived when the seller had already left it. */
  offer: (note: SaleWithDocument, sellerId: string, document: PrintableDocument) => void;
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
export function isTyping(): boolean {
  const field = document.activeElement;
  const typed = field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field.value : "";
  return typed !== "" || hasDialog();
}
const hasDialog = () => document.querySelector('[role="dialog"], [role="alertdialog"]') !== null;

/**
 * The boletas and facturas of the last sales, from the sale until they are printed. It stays when the seller goes to
 * another screen or locks the register. The customer always leaves with a paper: when the document does not come, the
 * sale note is printed. In the middle of the next sale nothing is printed by itself: it waits for a tap.
 */
export function SaleDocumentsProvider({ children }: { children: ReactNode }) {
  const { cart, seller } = usePosSession();
  const printDocument = usePrintDocument();
  const printSaleNote = usePrintNote();
  const [documents, setDocuments] = useState<SaleDocument[]>([]);
  const current = useRef<SaleDocument[]>([]);
  const waits = useRef(new Map<string, AbortController>());
  const busy = useRef(false);
  const isPrinting = useIsPrinting();
  const latest = useRef({ cart, seller, printDocument, printSaleNote, isPrinting });
  latest.current = { cart, seller, printDocument, printSaleNote, isPrinting };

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

  const isFree = useCallback(
    () => !busy.current && latest.current.cart.items.length === 0 && !isTyping() && !latest.current.isPrinting(),
    [],
  );
  /** Whoever is at the register now, who may not be the one who sold. */
  const whoGives = useCallback((sellerId: string) => latest.current.seller?.id ?? sellerId, []);
  const stop = useCallback((id: string) => {
    waits.current.get(id)?.abort();
    waits.current.delete(id);
  }, []);
  /** Only what opened the print dialog counts as printed. */
  const printNow = useCallback(
    ({ note }: SaleDocument, document: PrintableDocument | null) => {
      const opened = () => {
        const entry = find(note.id);
        if (!entry) return;
        if (!document) replace({ ...entry, notePrinted: true });
        else if (entry.step === "ready") replace({ ...entry, printed: true });
      };
      if (document) latest.current.printDocument(document, note, opened);
      else latest.current.printSaleNote(note, opened);
    },
    [find, replace],
  );

  const wait = useCallback(
    async (id: string) => {
      const start = find(id);
      if (!start) return;
      const { note, sellerId } = start;
      stop(id);
      const controller = new AbortController();
      waits.current.set(id, controller);
      const { signal } = controller;
      replace({ note, sellerId, notePrinted: start.notePrinted, step: "waiting" });
      // It counts as given once it is asked for, so not while it could not be printed at once.
      const ask = (timeoutMs?: number) =>
        askDocument(id, whoGives(sellerId), { signal, onlyCheck: !isFree(), timeoutMs });
      let answer = await waitForDocument(ask, signal);
      // An answer at once finds the payment dialog still closing.
      if (!isFree()) await new Promise((resolve) => setTimeout(resolve, DIALOG_CLOSE_MS));
      // They closed it: asking again would count as given.
      if (signal.aborted) return;
      if (answer?.status === "available" && isFree()) {
        const again = await ask();
        if (again.status === "ready" || again.status === "refused") answer = again;
      }
      const entry = find(id);
      if (signal.aborted || !entry) return;
      waits.current.delete(id);
      const base = { note, sellerId, notePrinted: entry.notePrinted };
      let next: SaleDocument;
      if (answer?.status === "ready") {
        const { document } = answer;
        next = { ...base, step: "ready", issued: document, document, printed: false };
      } else if (answer?.status === "available") {
        next = { ...base, step: "ready", issued: answer, document: null, printed: false };
      } else if (answer) next = { ...base, step: "refused", reason: answer.reason };
      else next = { ...base, step: "late" };
      replace(next);
      if (!isFree()) return;
      if (next.step !== "ready") {
        if (!next.notePrinted) printNow(next, null);
      } else if (next.document) printNow(next, next.document);
    },
    [find, isFree, printNow, replace, stop, whoGives],
  );

  const print = useCallback(
    async (id: string) => {
      const entry = find(id);
      if (entry?.step !== "ready" || entry.asking) return;
      if (entry.document) {
        printNow(entry, entry.document);
        return;
      }
      replace({ ...entry, asking: true });
      // They tapped it, so what the search already had does not matter: only if they go on typing or scanning.
      let typed = false;
      const onKey = () => {
        typed = true;
      };
      window.addEventListener("keydown", onKey, true);
      const answer = await askDocument(id, whoGives(entry.sellerId));
      window.removeEventListener("keydown", onKey, true);
      const now = find(id);
      // They closed it meanwhile.
      if (now?.step !== "ready") return;
      if (answer.status === "refused") {
        const { note, sellerId, notePrinted } = now;
        replace({ note, sellerId, notePrinted, step: "refused", reason: answer.reason });
      } else if (answer.status === "ready") {
        const next = { ...now, document: answer.document, asking: false };
        replace(next);
        if (!typed && !hasDialog()) printNow(next, answer.document);
      } else {
        replace({ ...now, asking: false });
        toast.error("No se pudo imprimir. Revisa la conexión e inténtalo de nuevo.");
      }
    },
    [find, printNow, replace, whoGives],
  );

  const value = useMemo<SaleDocuments>(
    () => ({
      documents,
      add(note, sellerId) {
        const others = current.current.filter((entry) => !hasPaper(entry));
        save([{ note, sellerId, notePrinted: false, step: "waiting" }, ...others]);
        void wait(note.id);
      },
      offer(note, sellerId, document) {
        stop(note.id);
        const others = current.current.filter((entry) => entry.note.id !== note.id);
        const entry = { note, sellerId, notePrinted: true, step: "ready", printed: false } as const;
        save([{ ...entry, issued: document, document }, ...others]);
      },
      clearPrinted: () => save(current.current.filter((entry) => !hasPaper(entry))),
      retry: (id) => void wait(id),
      print: (id) => void print(id),
      printNote(id) {
        const entry = find(id);
        if (entry) printNow(entry, null);
      },
      close(id) {
        stop(id);
        save(current.current.filter(({ note }) => note.id !== id));
      },
      setBusy(next) {
        busy.current = next;
      },
    }),
    [documents, find, print, printNow, save, stop, wait],
  );
  return <SaleDocumentsContext value={value}>{children}</SaleDocumentsContext>;
}

export function useSaleDocuments(): SaleDocuments {
  const value = use(SaleDocumentsContext);
  if (!value) throw new Error("useSaleDocuments must be used inside <SaleDocumentsProvider>");
  return value;
}
