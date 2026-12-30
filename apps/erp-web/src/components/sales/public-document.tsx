"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import type { PublicDocumentResponse } from "@ticketya/erp-api/schemas/document-links";
import { formatLimaDateTime } from "@ticketya/shared";
import { CircleCheckIcon, ClockIcon, DownloadIcon, FileCodeIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { EmptyState, ErrorState } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatMoney, formatQuantity, formatUnitPrice } from "@/lib/amounts";
import { apiErrorMessage, apiErrorStatus, parseResponse, publicApi } from "@/lib/api";
import { documentNumber } from "@/lib/document-status";
import { readDataUrl, saveResponse } from "@/lib/files";
import { DOC_TYPES } from "@/lib/parties";
import { fileName, PRINTED_TYPES } from "@/lib/printed-document";
import { PrintJob } from "./print-job";
import { PrintedDocument } from "./printed-document";

const api = publicApi();

/** The document of a link, for a customer without an account. */
export function PublicDocument({ token }: { token: string }) {
  const query = useQuery({
    queryKey: ["public-document", token],
    queryFn: () => parseResponse(api[":token"].$get({ param: { token } })),
  });
  // What was said with a reason is not a failure to try again.
  const status = apiErrorStatus(query.error);
  const refused = status === 404 || status === 409;
  return (
    <main className="mx-auto grid w-full max-w-2xl gap-4 p-4 md:py-10">
      {refused ? (
        <EmptyState title="No podemos mostrar este comprobante" description={apiErrorMessage(query.error)} />
      ) : query.data ? (
        <Content token={token} {...query.data} />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={query.refetch} />
      ) : (
        <Skeleton className="h-96 w-full" role="status" aria-label="Cargando" />
      )}
      <p className="text-center text-muted-foreground text-xs">Emitido con TicketYa</p>
    </main>
  );
}

function Content({ token, document, accepted, hash, phone, hasLogo }: PublicDocumentResponse & { token: string }) {
  const { issuer, customer, currency, credits } = document;
  return (
    <article className="grid gap-6 rounded-xl border bg-card p-4 md:p-6">
      <header className="grid gap-1">
        <p className="wrap-anywhere font-medium">{issuer.name}</p>
        <p className="text-muted-foreground text-sm tabular-nums">
          RUC {issuer.ruc}
          {phone ? ` · Tel. ${phone}` : null}
        </p>
        <h1 className="mt-3 font-semibold text-2xl">
          {PRINTED_TYPES[document.type]} <span className="whitespace-nowrap">{documentNumber(document)}</span>
        </h1>
        <p className="text-muted-foreground text-sm">Emitida el {formatLimaDateTime(document.issuedAt)}</p>
      </header>
      <SunatState accepted={accepted} />
      {hash ? (
        <Files token={token} document={document} hash={hash} phone={phone} hasLogo={hasLogo} />
      ) : (
        <p className="text-sm">El negocio todavía lo está preparando. Vuelve a abrir este enlace en unos minutos.</p>
      )}
      <dl className="grid gap-1.5 text-sm">
        <Row label="Cliente">
          {customer ? (
            <>
              {customer.name}
              <span className="block text-muted-foreground tabular-nums">
                {DOC_TYPES[customer.docType]} {customer.docNumber}
              </span>
            </>
          ) : (
            "Clientes varios"
          )}
        </Row>
        {credits ? (
          <Row label="Modifica">
            {credits.series}-{credits.number}
            <span className="block text-muted-foreground">{credits.reason}</span>
          </Row>
        ) : null}
      </dl>
      <ul aria-label="Productos" className="grid gap-3 border-t pt-4 text-sm tabular-nums">
        {document.lines.map((line) => (
          <li key={line.position} className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="wrap-anywhere font-medium">{line.description}</p>
              <p className="text-muted-foreground">
                {formatQuantity(line.quantity)} {line.unitName} × {formatUnitPrice(line.unitPrice, currency)}
              </p>
            </div>
            <p className="shrink-0">{formatMoney(line.total, currency)}</p>
          </li>
        ))}
      </ul>
      <dl className="grid gap-1.5 border-t pt-4 text-sm tabular-nums">
        <Row label="IGV">{formatMoney(document.igv, currency)}</Row>
        <Row label="Total">
          <span className="font-semibold text-2xl text-primary">{formatMoney(document.total, currency)}</span>
        </Row>
      </dl>
    </article>
  );
}

const SunatState = ({ accepted }: { accepted: boolean }) =>
  accepted ? (
    <p className="flex items-center gap-2 rounded-lg bg-success/10 p-3 font-medium text-sm text-success">
      <CircleCheckIcon className="size-5 shrink-0" aria-hidden /> SUNAT aceptó este comprobante.
    </p>
  ) : (
    <div className="flex items-start gap-2 rounded-lg bg-warning/15 p-3 text-sm">
      <ClockIcon className="size-5 shrink-0" aria-hidden />
      <p>
        <span className="font-medium">Pendiente: SUNAT todavía no lo acepta.</span> Vuelve a abrir este enlace más tarde
        para comprobarlo.
      </p>
    </div>
  );

function Files({
  token,
  document,
  hash,
  phone,
  hasLogo,
}: Pick<PublicDocumentResponse, "document" | "phone" | "hasLogo"> & { token: string; hash: string }) {
  const [printing, setPrinting] = useState(false);
  // Before it is asked for: browsers only let a page print just after a touch.
  const logo = useQuery({
    queryKey: ["public-logo", token],
    enabled: hasLogo,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async () => {
      const response = await api[":token"].logo.$get({ param: { token } });
      if (!response.ok) await parseResponse(response);
      return readDataUrl(await response.blob());
    },
  });
  const xml = useMutation({
    mutationFn: async () => {
      const response = await api[":token"].xml.$get({ param: { token } });
      if (!response.ok) await parseResponse(response);
      await saveResponse(response, `${fileName(document)}.xml`);
    },
  });
  return (
    <div className="grid gap-2">
      <div className="grid gap-2 sm:grid-cols-2">
        <Button className="h-11" disabled={logo.isLoading} onClick={() => setPrinting(true)}>
          <DownloadIcon /> Guardar PDF o imprimir
        </Button>
        <Button variant="outline" className="h-11" disabled={xml.isPending} onClick={() => xml.mutate()}>
          <FileCodeIcon /> Descargar XML
        </Button>
      </div>
      <p className="text-muted-foreground text-sm">
        Para guardarlo, elige «Guardar como PDF» en la ventana de impresión. El XML es el archivo para tu contador. Si
        no se abre ninguna ventana, abre este enlace en Chrome o en Safari.
      </p>
      {xml.error ? (
        <p role="alert" className="text-destructive text-sm">
          {apiErrorMessage(xml.error)}
        </p>
      ) : null}
      {printing ? (
        <PrintJob
          name={fileName(document)}
          number={documentNumber(document)}
          paper="a4"
          onDone={() => setPrinting(false)}
        >
          <PrintedDocument document={document} hash={hash} paper="a4" logo={logo.data} phone={phone} seller={null} />
        </PrintJob>
      ) : null}
    </div>
  );
}

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex items-baseline justify-between gap-4">
    <dt className="text-muted-foreground">{label}</dt>
    <dd className="wrap-anywhere min-w-0 text-right">{children}</dd>
  </div>
);
