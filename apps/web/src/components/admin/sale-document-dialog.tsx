"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SaleNoteSummary } from "@ticketya/shared";
import { Copy, Link, Printer, Share2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { DocumentTicket } from "@/components/pos/document-ticket";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { adminApi, apiErrorMessage, parseResponse } from "@/lib/api";
import { buildDocumentTicket, type DocumentTicketData } from "@/lib/pos/document-ticket";
import { DOCUMENT_NAMES, documentNumber } from "@/lib/sale-document";
import { ErrorState, LoadingRows, Spinner } from "./common";
import { useSettings, useStores } from "./queries";
import "@/components/pos/print-area.css";

const RETRY_MS = 3000;
const MAX_RETRIES = 10;

/** Longer than the server waits for the ERP. */
const REQUEST_TIMEOUT_MS = 8000;
const LOGO_TIMEOUT_MS = 3000;

const documentApi = adminApi.api.v1.admin["sale-notes"][":id"].document;

const askPaper = (id: string, preview: boolean) =>
  inTime((signal) =>
    parseResponse(documentApi.print.$post({ param: { id }, json: { preview } }, { init: { signal } })),
  );
/** The same one every time, until someone turns it off in the ERP. */
const askLink = (id: string) =>
  inTime((signal) => parseResponse(documentApi.share.$post({ param: { id } }, { init: { signal } })));

async function inTime<T>(ask: (signal: AbortSignal) => Promise<T>) {
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  try {
    return await ask(signal);
  } catch (error) {
    if (signal.aborted) return { status: "unavailable" as const };
    throw error;
  }
}
type Answer = Awaited<ReturnType<typeof askPaper>>;

/** `blocked`: already given in the ERP, and the browser wants one more touch to open its print dialog. */
type Printing = { data: DocumentTicketData; step: "opening" | "blocked" | "opened" };

/** Why there is no paper to show. */
function whyNot(answer: { status: string; reason?: string }): string {
  if (answer.reason) return answer.reason;
  if (answer.status === "pending") return "Todavía no está listo. Inténtalo en un momento.";
  return "El ERP no respondió. Inténtalo en un momento.";
}

const canRetry = (answer?: Answer) => answer?.status === "pending" || answer?.status === "unavailable";

/** The boleta or factura as it goes on paper. Looking at it is not giving it: only printing is. */
export function SaleDocumentDialog({ note, onClose }: { note: SaleNoteSummary; onClose: () => void }) {
  const queryClient = useQueryClient();
  const settings = useSettings();
  const stores = useStores();
  const [printing, setPrinting] = useState<Printing | null>(null);
  const paper = useQuery({
    queryKey: ["admin", "sale-note-paper", note.id],
    queryFn: async () => {
      const answer = await askPaper(note.id, true);
      // What was ready to print must not be given any more.
      if (answer.status === "refused") setPrinting(null);
      return answer;
    },
    gcTime: 0,
    refetchInterval: ({ state }) => (canRetry(state.data) && state.dataUpdateCount < MAX_RETRIES ? RETRY_MS : false),
  });

  const toTicket = (document: Extract<Answer, { status: "ready" }>["document"]) => {
    const business = settings.data?.settings;
    if (!business) return null;
    return buildDocumentTicket(
      document,
      {
        ...{ series: note.series, number: note.number },
        printInfo: { sellerName: note.sellerName, paymentMethodNames: {}, change: null },
      },
      {
        settings: business,
        store: stores.data?.stores.find(({ id }) => id === note.storeId) ?? null,
        logoDataUrl: `/api/v1/files/logo?v=${business.logoVersion ?? ""}`,
      },
    );
  };

  const print = useMutation({
    mutationFn: () => askPaper(note.id, false),
    // Offline it fails now, instead of giving the document later, when nobody waits for the paper.
    networkMode: "always",
    onSuccess: (answer) => {
      const data = answer.status === "ready" ? toTicket(answer.document) : null;
      setPrinting(data && { data, step: "opening" });
      if (answer.status !== "ready") {
        toast.error(whyNot(answer));
        queryClient.setQueryData(["admin", "sale-note-paper", note.id], answer);
      }
    },
    onError: (error) => toast.error(apiErrorMessage(error, "No se pudo imprimir.")),
  });

  const share = useMutation({
    mutationFn: () => askLink(note.id),
    networkMode: "always",
    onSuccess: (answer) => {
      if (answer.status === "ready") return;
      toast.error(whyNot(answer));
      if (answer.status !== "refused") return;
      setPrinting(null);
      queryClient.setQueryData(["admin", "sale-note-paper", note.id], answer);
    },
    onError: (error) => toast.error(apiErrorMessage(error, "No se pudo crear el enlace.")),
  });

  // What is already on the screen stays when asking again fails. Without the stores, only a phone is missing.
  const failed = [paper, settings].find((query) => query.isError && !query.data);
  const isLoading = !failed && (paper.isPending || settings.isPending || stores.isPending);
  const ticket = !failed && !isLoading && paper.data?.status === "ready" ? toTicket(paper.data.document) : null;
  const name = note.document ? DOCUMENT_NAMES[note.document.type] : "Comprobante";
  const number = note.document ? documentNumber(note.document) : null;

  const isBusy = print.isPending || printing?.step === "opening";
  const isGiving = isBusy || share.isPending;
  const link = share.data?.status === "ready" && paper.data?.status !== "refused" ? share.data.url : null;
  // The ERP may be saving that it was given: without the dialog, nobody would get the paper or the link.
  const close = () => {
    if (!isGiving) onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : close())}>
      {/* Printed with the menu of the browser, the ERP would not know that it was given. */}
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md print:hidden">
        <DialogHeader>
          <DialogTitle>
            {name} {number}
          </DialogTitle>
          <DialogDescription>
            Al imprimirla o crear su enlace cuenta como entregada al cliente, y ya no se podrá anular.
          </DialogDescription>
        </DialogHeader>

        {isLoading ? <LoadingRows rows={4} /> : null}
        {failed ? <ErrorState error={failed.error} onRetry={() => void failed.refetch()} /> : null}
        {!failed && !isLoading && paper.data && paper.data.status !== "ready" ? (
          <div className="flex items-center justify-between gap-2 rounded-lg bg-muted p-3 text-sm">
            <p role="status">{whyNot(paper.data)}</p>
            {canRetry(paper.data) ? (
              <Button variant="outline" size="sm" onClick={() => void paper.refetch()} disabled={paper.isFetching}>
                Reintentar
              </Button>
            ) : null}
          </div>
        ) : null}
        {ticket ? (
          <div className="flex justify-center rounded-lg bg-muted p-3">
            <DocumentTicket data={ticket} />
          </div>
        ) : null}

        {link ? <CustomerLink url={link} title={`${name} ${number}`} /> : null}

        <DialogFooter>
          <Button variant="outline" onClick={close} disabled={isGiving}>
            Cerrar
          </Button>
          {link ? null : (
            <Button variant="outline" onClick={() => share.mutate()} disabled={!ticket || isGiving}>
              {share.isPending ? <Spinner /> : <Link aria-hidden />}
              Crear enlace
            </Button>
          )}
          {printing?.step === "blocked" ? (
            <Button onClick={() => window.print()}>
              <Printer aria-hidden />
              Imprimir ahora
            </Button>
          ) : (
            <Button onClick={() => print.mutate()} disabled={!ticket || isGiving}>
              {isBusy ? <Spinner /> : <Printer aria-hidden />}
              Imprimir
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
      {printing ? (
        <PrintedPaper
          data={printing.data}
          onStep={(step) =>
            setPrinting((current) => (current?.data === printing.data ? { ...current, step } : current))
          }
        />
      ) : null}
    </Dialog>
  );
}

/** To send it: with the apps of the device when the browser can, or copied. */
function CustomerLink({ url, title }: { url: string; title: string }) {
  const field = useRef<HTMLInputElement>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Enlace copiado.");
    } catch {
      field.current?.select();
      toast.error("El navegador no dejó copiarlo. Cópialo desde el recuadro.");
    }
  }
  async function send() {
    try {
      await navigator.share({ title, url });
    } catch (error) {
      // Closing the list of apps without choosing one is not an error.
      if (error instanceof DOMException && error.name === "AbortError") return;
      toast.error("No se pudo enviar. Copia el enlace.");
    }
  }
  return (
    <section aria-label="Enlace para el cliente" className="grid gap-2 rounded-lg border p-3 text-sm">
      <p className="text-muted-foreground">
        Con este enlace el cliente descarga su comprobante sin tener una cuenta. Se desactiva desde el ERP.
      </p>
      <Input ref={field} readOnly value={url} aria-label="Enlace" onFocus={(event) => event.target.select()} />
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => void copy()}>
          <Copy aria-hidden />
          Copiar enlace
        </Button>
        {typeof navigator.share === "function" ? (
          <Button variant="outline" size="sm" onClick={() => void send()}>
            <Share2 aria-hidden />
            Enviar
          </Button>
        ) : null}
      </div>
    </section>
  );
}

/** Prints it once for each `data`. It stays: some browsers draw the paper after `print()` returned. */
function PrintedPaper({ data, onStep }: { data: DocumentTicketData; onStep: (step: "blocked" | "opened") => void }) {
  const areaRef = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another copy is another `data`.
  useEffect(() => {
    let cancelled = false;
    let hasOpened = false;
    const opened = () => {
      hasOpened = true;
      onStep("opened");
    };
    window.addEventListener("beforeprint", opened);
    const images = [...(areaRef.current?.querySelectorAll("img") ?? [])];
    const logo = Promise.all(images.map((image) => image.decode().catch(() => undefined)));
    // It is worth a moment, but not leaving the customer without paper.
    const enough = new Promise((resolve) => setTimeout(resolve, LOGO_TIMEOUT_MS));
    Promise.race([logo, enough]).then(() => {
      if (cancelled) return;
      window.print();
      // Safari does not open it long after a touch, or asks first. Only an open dialog counts.
      if (!hasOpened) onStep("blocked");
    });
    return () => {
      cancelled = true;
      window.removeEventListener("beforeprint", opened);
    };
  }, [data]);
  return createPortal(
    <div className="pos-print-area" ref={areaRef}>
      {/* Here and not in the stylesheet, so the rest of the panel prints with its margins. */}
      <style>{"@page { margin: 0; }"}</style>
      <DocumentTicket data={data} />
    </div>,
    document.body,
  );
}
