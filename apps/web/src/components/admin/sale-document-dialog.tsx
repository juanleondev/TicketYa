"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SaleNoteSummary } from "@ticketya/shared";
import { Printer } from "lucide-react";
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
import { adminApi, apiErrorMessage, parseResponse } from "@/lib/api";
import { buildDocumentTicket, type DocumentTicketData } from "@/lib/pos/document-ticket";
import { DOCUMENT_NAMES, documentNumber } from "@/lib/sale-document";
import { ErrorState, LoadingRows, Spinner } from "./common";
import { useSettings, useStores } from "./queries";
import "@/app/pos/print.css";

const RETRY_MS = 3000;
const MAX_RETRIES = 10;

const askPaper = (id: string, preview: boolean) =>
  parseResponse(adminApi.api.v1.admin["sale-notes"][":id"].document.print.$post({ param: { id }, json: { preview } }));
type Answer = Awaited<ReturnType<typeof askPaper>>;

/** Why there is no paper to show. */
function whyNot(answer: Exclude<Answer, { status: "ready" }>): string {
  if (answer.status === "refused") return answer.reason;
  if (answer.status === "pending") return "Todavía no está listo. Inténtalo en un momento.";
  return "El ERP no respondió. Inténtalo en un momento.";
}

/** The boleta or factura as it goes on paper. Looking at it is not giving it: only printing is. */
export function SaleDocumentDialog({ note, onClose }: { note: SaleNoteSummary; onClose: () => void }) {
  const queryClient = useQueryClient();
  const settings = useSettings();
  const stores = useStores();
  const [printing, setPrinting] = useState<DocumentTicketData | null>(null);
  const paper = useQuery({
    queryKey: ["admin", "sale-note-paper", note.id],
    queryFn: () => askPaper(note.id, true),
    gcTime: 0,
    refetchInterval: ({ state }) => {
      const waits = state.data?.status === "pending" || state.data?.status === "unavailable";
      return waits && state.dataUpdateCount < MAX_RETRIES ? RETRY_MS : false;
    },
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
    onSuccess: (answer) => {
      if (answer.status === "ready") setPrinting(toTicket(answer.document));
      else {
        toast.error(whyNot(answer));
        queryClient.setQueryData(["admin", "sale-note-paper", note.id], answer);
      }
    },
    onError: (error) => toast.error(apiErrorMessage(error, "No se pudo imprimir.")),
  });

  const error = paper.error ?? settings.error ?? stores.error;
  const isLoading = !error && (paper.isPending || settings.isPending || stores.isPending);
  const ticket = !error && !isLoading && paper.data?.status === "ready" ? toTicket(paper.data.document) : null;
  const name = note.document ? DOCUMENT_NAMES[note.document.type] : "Comprobante";

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {name} {note.document ? documentNumber(note.document) : null}
          </DialogTitle>
          <DialogDescription>
            Al imprimirla cuenta como entregada al cliente, y ya no se podrá anular.
          </DialogDescription>
        </DialogHeader>

        {isLoading ? <LoadingRows rows={4} /> : null}
        {error ? (
          <ErrorState
            error={error}
            onRetry={() => {
              for (const query of [paper, settings, stores]) if (query.isError) void query.refetch();
            }}
          />
        ) : null}
        {!error && !isLoading && paper.data && paper.data.status !== "ready" ? (
          <p role="status" className="rounded-lg bg-muted p-3 text-sm">
            {whyNot(paper.data)}
          </p>
        ) : null}
        {ticket ? (
          <div className="flex justify-center rounded-lg bg-muted p-3">
            <DocumentTicket data={ticket} />
          </div>
        ) : null}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cerrar
          </Button>
          <Button onClick={() => print.mutate()} disabled={!ticket || print.isPending}>
            {print.isPending ? <Spinner /> : <Printer aria-hidden />}
            Imprimir
          </Button>
        </DialogFooter>
      </DialogContent>
      {printing ? <PrintedPaper data={printing} /> : null}
    </Dialog>
  );
}

/** Prints it once for each `data`. It stays: some browsers draw the paper after `print()` returned. */
function PrintedPaper({ data }: { data: DocumentTicketData }) {
  const areaRef = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another copy is another `data`.
  useEffect(() => {
    let cancelled = false;
    const images = [...(areaRef.current?.querySelectorAll("img") ?? [])];
    Promise.all(images.map((image) => image.decode().catch(() => undefined))).then(() => {
      if (!cancelled) window.print();
    });
    return () => {
      cancelled = true;
    };
  }, [data]);
  return createPortal(
    <div className="pos-print-area" ref={areaRef}>
      <DocumentTicket data={data} />
    </div>,
    document.body,
  );
}
