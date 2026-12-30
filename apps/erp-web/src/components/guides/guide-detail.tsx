"use client";

import { useQuery } from "@tanstack/react-query";
import type { DespatchGuide } from "@ticketya/erp-api/schemas/despatch-guides";
import { formatLimaDateTime } from "@ticketya/shared";
import Link from "next/link";
import type { ReactNode } from "react";
import { z } from "zod";
import { BackLink, EmptyState, ErrorState, Notice, PageHeader } from "@/components/common";
import { Section } from "@/components/form/fields";
import { placesQuery } from "@/components/inventory/places";
import { StockMoves } from "@/components/inventory/stock-moves";
import { StatusBadge } from "@/components/sales/status-badge";
import { useWorkspace } from "@/components/shell/workspace";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatQuantity } from "@/lib/amounts";
import { apiErrorStatus, parseResponse } from "@/lib/api";
import { formatDate } from "@/lib/dates";
import { documentNumber, isMoving } from "@/lib/document-status";
import {
  DRIVER_IDS,
  describeGuideReason,
  describeLeaving,
  describePlace,
  describeTransport,
  formatWeight,
} from "@/lib/guides";
import { DOC_TYPES } from "@/lib/parties";
import { DOCUMENT_TYPES } from "@/lib/sales-document";

const LINK = "font-medium text-primary underline-offset-4 hover:underline";

/** A despatch guide as it was issued. */
export function GuideDetail({ id }: { id: string }) {
  const { api } = useWorkspace();
  const isId = z.uuid().safeParse(id).success;
  const query = useQuery({
    queryKey: ["despatch-guide", id.toLowerCase()],
    queryFn: async () => (await parseResponse(api["despatch-guides"][":id"].$get({ param: { id } }))).guide,
    enabled: isId,
    // Not forever: the database sleeps while nobody asks it.
    refetchInterval: ({ state }) =>
      state.data && isMoving(state.data.status) && state.dataUpdateCount < 20 ? 10_000 : false,
  });
  return (
    <>
      <BackLink href="/despatch-guides">Guías</BackLink>
      {content()}
    </>
  );

  function content() {
    if (!isId || apiErrorStatus(query.error) === 404) {
      return (
        <EmptyState
          title="No encontramos esta guía"
          description="Puede que el enlace esté incompleto o que sea de una sucursal que no ves."
        />
      );
    }
    // Only its state changes, so what was already read is still right.
    if (query.data) return <Guide guide={query.data} />;
    if (query.isError) return <ErrorState error={query.error} onRetry={query.refetch} />;
    return <Skeleton className="h-64 w-full" role="status" aria-label="Cargando" />;
  }
}

function Guide({ guide }: { guide: DespatchGuide }) {
  const { api } = useWorkspace();
  const places = useQuery(placesQuery(api));
  const { recipient, salesDocument, transfer, transport, origin, destination } = guide;
  const leaving = describeLeaving(guide.status);
  const nameOf = (code: string | null) => {
    const found = code ? places.data?.branches.find((branch) => branch.establishmentCode === code) : undefined;
    return found ? <span className="block text-muted-foreground">{found.name}</span> : null;
  };
  return (
    <>
      <PageHeader
        title={`Guía ${documentNumber(guide)}`}
        description={`Emitida el ${formatLimaDateTime(guide.issuedAt)}`}
        actions={<StatusBadge status={guide.status} />}
      />
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="grid min-w-0 gap-4">
          {leaving ? <Notice title={leaving}>{null}</Notice> : null}
          <Section title="Productos">
            <Lines guide={guide} />
          </Section>
          <Section title="Recorrido">
            <dl className="grid gap-4 text-sm sm:grid-cols-2">
              <Block label="Sale de">
                {describePlace(origin)}
                {nameOf(guide.issuer.establishmentCode)}
              </Block>
              <Block label="Llega a">
                {describePlace(destination)}
                {nameOf(destination.establishmentCode)}
              </Block>
            </dl>
          </Section>
          {guide.movesStock ? (
            <StockMoves document={guide} empty="Esta guía no movió stock." />
          ) : (
            <Section title="Movimientos de stock">
              <p className="text-muted-foreground text-sm">
                {salesDocument
                  ? "Esta guía no mueve stock: los productos ya salieron con su comprobante."
                  : transfer
                    ? "Esta guía no mueve stock: lo hace su traslado."
                    : "Esta guía no mueve stock."}
              </p>
            </Section>
          )}
        </div>
        <div className="grid gap-4">
          <Section title="Resumen">
            <dl className="grid gap-1.5 text-sm">
              <Row label="Destinatario">
                {recipient.id ? (
                  <Link href={`/customers/${recipient.id}`} className={LINK}>
                    {recipient.name}
                  </Link>
                ) : (
                  <span className="font-medium">{recipient.name}</span>
                )}
                <span className="block text-muted-foreground tabular-nums">
                  {DOC_TYPES[recipient.docType]} {recipient.docNumber}
                </span>
              </Row>
              <Row label="Motivo">
                {transfer ? (
                  <Link href={`/inventory/transfers/${transfer.id}`} className={LINK}>
                    {describeGuideReason(guide)}
                  </Link>
                ) : (
                  describeGuideReason(guide)
                )}
              </Row>
              {salesDocument ? (
                <Row label={DOCUMENT_TYPES[salesDocument.type]}>
                  <Link href={`/sales/${salesDocument.id}`} className={`tabular-nums ${LINK}`}>
                    {documentNumber(salesDocument)}
                  </Link>
                </Row>
              ) : null}
              <Row label="Sucursal">{places.data?.branches.find(({ id }) => id === guide.branchId)?.name ?? "—"}</Row>
              {guide.note ? <Row label="Nota">{guide.note}</Row> : null}
            </dl>
          </Section>
          <Section title="Transporte">
            <dl className="grid gap-1.5 text-sm tabular-nums">
              <Row label={transport.kind === "public" ? "Entrega al transportista" : "Salida"}>
                {formatDate(guide.transportDate)}
              </Row>
              <Row label="Peso total">{formatWeight(guide.grossWeight)}</Row>
              <Row label="Bultos">{formatQuantity(String(guide.packages))}</Row>
              <Row label="Va en">{describeTransport(guide)}</Row>
              {transport.kind === "private" ? (
                <>
                  <Row label="Placa">{transport.plate}</Row>
                  <Row label="Conductor">
                    {transport.driver.firstNames} {transport.driver.lastNames}
                    <span className="block text-muted-foreground">
                      {DRIVER_IDS[transport.driver.idType]} {transport.driver.idNumber}
                    </span>
                  </Row>
                  <Row label="Licencia">{transport.driver.licence}</Row>
                </>
              ) : null}
              {transport.kind === "public" ? (
                <>
                  <Row label="Empresa">
                    {transport.carrier.name}
                    <span className="block text-muted-foreground">RUC {transport.carrier.ruc}</span>
                  </Row>
                  {transport.carrier.mtcNumber ? <Row label="Registro MTC">{transport.carrier.mtcNumber}</Row> : null}
                </>
              ) : null}
            </dl>
          </Section>
        </div>
      </div>
    </>
  );
}

const Block = ({ label, children }: { label: string; children: ReactNode }) => (
  <div>
    <dt className="text-muted-foreground">{label}</dt>
    <dd className="wrap-anywhere">{children}</dd>
  </div>
);

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex items-baseline justify-between gap-4">
    <dt className="shrink-0 text-muted-foreground">{label}</dt>
    <dd className="wrap-anywhere min-w-0 text-right">{children}</dd>
  </div>
);

function Lines({ guide: { lines } }: { guide: DespatchGuide }) {
  // Null when it is not invoiced from here, such as a transfer.
  const invoices = lines.some(({ toInvoice }) => toInvoice !== null);
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Descripción</TableHead>
          <TableHead className="text-right">Cantidad</TableHead>
          {invoices ? <TableHead className="text-right">Por facturar</TableHead> : null}
        </TableRow>
      </TableHeader>
      <TableBody>
        {lines.map((line) => (
          <TableRow key={line.position}>
            <TableCell className="w-full min-w-44 whitespace-normal">
              {line.productId ? (
                <Link
                  href={`/inventory/stock/${line.productId}`}
                  className="text-primary underline-offset-4 hover:underline"
                >
                  {line.description}
                </Link>
              ) : (
                line.description
              )}
              <span className="block text-muted-foreground tabular-nums">
                {line.productId ? line.code : "Sin producto"}
              </span>
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {formatQuantity(line.quantity)}
              <span className="block text-muted-foreground">{line.unitName}</span>
            </TableCell>
            {invoices ? (
              <TableCell className="text-right tabular-nums">
                {line.toInvoice === null ? "—" : formatQuantity(line.toInvoice)}
              </TableCell>
            ) : null}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
