"use client";

import { useQuery } from "@tanstack/react-query";
import type { SalesDocument } from "@ticketya/erp-api/schemas/sales-documents";
import { formatLimaDateTime } from "@ticketya/shared";
import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { z } from "zod";
import { EmptyState, ErrorState, PageHeader } from "@/components/common";
import { Section } from "@/components/form/fields";
import { placesQuery } from "@/components/inventory/places";
import { useWorkspace } from "@/components/shell/workspace";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatMoney, formatQuantity, formatUnitPrice } from "@/lib/amounts";
import { apiErrorStatus, parseResponse } from "@/lib/api";
import { formatDate } from "@/lib/dates";
import { canIssueGuides, hasGoods } from "@/lib/despatch-guides";
import { documentNumber, isInvalid, isMoving, paymentStatus } from "@/lib/document-status";
import { DOC_TYPES } from "@/lib/parties";
import { COLLECTION_METHODS, CONDITIONS } from "@/lib/payment";
import { ALL_DOCUMENT_TYPES } from "@/lib/sales-document";
import { hasOpenVoid, mayVoid } from "@/lib/sales-void";
import { describeReason, formatChange, namePlaces } from "@/lib/stock";
import { cn } from "@/lib/utils";
import { CreditNotes, canCredit, isCreditable, isSale, useAnswered } from "./credit-notes";
import { FirstDelivery } from "./deliveries";
import { DocumentLink } from "./document-link";
import { documentMovementsQuery } from "./document-movements";
import { DocumentSending } from "./document-sending";
import { PrintDocument } from "./print-document";
import { StatusBadge } from "./status-badge";
import { nameOfUser, useUserNames } from "./user-names";
import { VoidLimit, VoidProgress, VoidSale } from "./void-sale";

const LOADING = <Skeleton className="h-64 w-full" role="status" aria-label="Cargando" />;

/** A factura, a boleta or a credit note as it was issued, and everything that happened to it. */
export function DocumentDetail({ id }: { id: string }) {
  const { api } = useWorkspace();
  const isId = z.uuid().safeParse(id).success;
  const query = useQuery({
    queryKey: ["sales-document", id.toLowerCase()],
    queryFn: async () => (await parseResponse(api["sales-documents"][":id"].$get({ param: { id } }))).document,
    enabled: isId,
    // SUNAT answers a moment after it is issued. Not forever: the database sleeps while nobody asks it.
    refetchInterval: ({ state }) =>
      state.data && isMoving(state.data.status) && state.dataUpdateCount < 20 ? 10_000 : false,
  });
  return (
    <>
      <Link
        href="/sales"
        className="mb-3 inline-flex items-center gap-1 text-muted-foreground text-sm underline-offset-4 hover:text-foreground hover:underline"
      >
        <ArrowLeftIcon className="size-4" aria-hidden /> Ventas
      </Link>
      {content()}
    </>
  );

  function content() {
    if (!isId || apiErrorStatus(query.error) === 404) {
      return (
        <EmptyState
          title="No encontramos este comprobante"
          description="Puede que el enlace esté incompleto o que sea de una sucursal que no ves."
        />
      );
    }
    // Only its state changes, so what was already read is still right.
    if (query.data) return <Detail document={query.data} />;
    return query.isError ? <ErrorState error={query.error} onRetry={query.refetch} /> : LOADING;
  }
}

function Detail({ document }: { document: SalesDocument }) {
  const { api, session } = useWorkspace();
  const users = useUserNames();
  const places = useQuery(placesQuery(api));
  const { customer, currency, credits, payment } = document;
  // Until then a credit note has moved no stock.
  useAnswered(credits && isMoving(document.status) ? 1 : 0);
  const money = (amount: string) => formatMoney(amount, currency);
  return (
    <>
      <PageHeader
        title={`${ALL_DOCUMENT_TYPES[document.type]} ${documentNumber(document)}`}
        description={`Emitida el ${formatLimaDateTime(document.issuedAt)}`}
        actions={
          <>
            <StatusBadge status={document.status} />
            {isCreditable(document) && !hasOpenVoid(document) && canCredit(session.roles) ? (
              <Link
                href={`/sales/${document.id}/credit-note`}
                className={cn(buttonVariants({ variant: "outline", size: "lg", className: "h-11 lg:h-9" }))}
              >
                Nota de crédito
              </Link>
            ) : null}
            {isSale(document) &&
            !isInvalid(document.status) &&
            !hasOpenVoid(document) &&
            hasGoods(document) &&
            canIssueGuides(session.roles) ? (
              <Link
                href={`/sales/${document.id}/guide`}
                className={cn(buttonVariants({ variant: "outline", size: "lg", className: "h-11 lg:h-9" }))}
              >
                Emitir guía
              </Link>
            ) : null}
            <PrintDocument document={document} />
            <VoidSale document={document} />
          </>
        }
      />
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="grid min-w-0 gap-4">
          <Section title="Productos" description="Los precios incluyen IGV.">
            <Lines document={document} money={money} />
          </Section>
          {document.void ? (
            // Another request starts again: nothing of the one before.
            <VoidProgress key={document.void.requestedAt} document={document} asked={document.void} />
          ) : null}
          {isSale(document) ? <CreditNotes document={document} /> : null}
          <DocumentSending document={document} />
          <StockMoves sourceId={document.id} branchId={document.branchId} empty="Este comprobante no movió stock." />
        </div>
        <div className="grid gap-4">
          <Section title="Resumen">
            <dl className="grid gap-1.5 text-sm">
              <Row label="Cliente">
                {customer ? (
                  <>
                    <Link
                      href={`/customers/${customer.id}`}
                      className="font-medium text-primary underline-offset-4 hover:underline"
                    >
                      {customer.name}
                    </Link>
                    <span className="block text-muted-foreground tabular-nums">
                      {DOC_TYPES[customer.docType]} {customer.docNumber}
                    </span>
                    {customer.address ? <span className="block text-muted-foreground">{customer.address}</span> : null}
                  </>
                ) : (
                  "Sin datos del cliente"
                )}
              </Row>
              <Row label="Sucursal">
                {places.data?.branches.find(({ id }) => id === document.branchId)?.name ?? "—"}
              </Row>
              <Row label="Vendedor">{nameOfUser(users, document.issuedBy)}</Row>
              <Row label="Entregado">
                <FirstDelivery id={document.id} />
              </Row>
              {mayVoid(session, document) ? (
                <Row label="Se puede anular">
                  <VoidLimit document={document} />
                </Row>
              ) : null}
              {Date.parse(document.issuedAt) - Date.parse(document.soldAt) >= 60_000 ? (
                <Row label="Vendido">{formatLimaDateTime(document.soldAt)}</Row>
              ) : null}
              {document.exchangeRate ? <Row label="Tipo de cambio">S/ {document.exchangeRate}</Row> : null}
            </dl>
            <dl className="mt-4 grid gap-1.5 border-t pt-4 text-sm tabular-nums">
              <Row label="Gravado">{money(document.taxed)}</Row>
              {Number(document.exempt) > 0 ? <Row label="Exonerado">{money(document.exempt)}</Row> : null}
              {Number(document.unaffected) > 0 ? <Row label="Inafecto">{money(document.unaffected)}</Row> : null}
              <Row label={`IGV (${Number(document.igvPercentage)} %)`}>{money(document.igv)}</Row>
              <Row label="Total">
                <span className="font-semibold text-2xl text-primary">{money(document.total)}</span>
              </Row>
            </dl>
            {isInvalid(document.status) ? (
              <p className="mt-3 text-destructive text-sm">Este comprobante no tiene validez para SUNAT.</p>
            ) : null}
          </Section>
          <DocumentLink document={document} />
          {credits ? (
            <Section title="Qué acredita">
              <dl className="grid gap-1.5 text-sm">
                <Row label="Comprobante">
                  <Link
                    href={`/sales/${credits.id}`}
                    className="font-medium text-primary tabular-nums underline-offset-4 hover:underline"
                  >
                    {credits.series}-{credits.number}
                  </Link>
                </Row>
                <Row label="Motivo">{credits.reason}</Row>
                <Row label="Mercadería">{credits.returnsGoods ? "Vuelve al almacén" : "No vuelve"}</Row>
              </dl>
            </Section>
          ) : null}
          {payment ? (
            <Section title="Pago">
              <dl className="grid gap-1.5 text-sm tabular-nums">
                <Row label={CONDITIONS[payment.condition]}>{paymentStatus(document)}</Row>
                <Row label="Pagado">{money(payment.paid)}</Row>
                {Number(payment.credited) > 0 ? (
                  <Row label="Descontado de la deuda">{money(payment.credited)}</Row>
                ) : null}
                {Number(payment.balance) > 0 ? <Row label="Saldo">{money(payment.balance)}</Row> : null}
                {Number(payment.toReturn) > 0 ? (
                  <Row label="Por devolver al cliente">{money(payment.toReturn)}</Row>
                ) : null}
              </dl>
              {payment.instalments.length > 0 ? (
                <Dated
                  title="Cuotas"
                  rows={payment.instalments.map(({ amount, dueDate }) => ({
                    key: dueDate,
                    text: `Vence el ${formatDate(dueDate)}`,
                    amount: money(amount),
                  }))}
                />
              ) : null}
              {payment.payments.length > 0 ? (
                <Dated
                  title="Pagos"
                  rows={payment.payments.map(({ method, amount, reference, paidAt }, index) => ({
                    key: `${paidAt} ${index}`,
                    text: [COLLECTION_METHODS[method], reference && `N.º ${reference}`, formatLimaDateTime(paidAt)]
                      .filter(Boolean)
                      .join(" · "),
                    amount: money(amount),
                  }))}
                />
              ) : null}
            </Section>
          ) : null}
        </div>
      </div>
    </>
  );
}

export const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex items-baseline justify-between gap-4">
    <dt className="shrink-0 text-muted-foreground">{label}</dt>
    <dd className="min-w-0 break-words text-right">{children}</dd>
  </div>
);

const Dated = ({ title, rows }: { title: string; rows: { key: string; text: string; amount: string }[] }) => (
  <div className="mt-4 border-t pt-4 text-sm">
    <h3 className="font-medium">{title}</h3>
    <ul aria-label={title} className="mt-1.5 grid gap-1.5">
      {rows.map(({ key, text, amount }) => (
        <li key={key} className="flex justify-between gap-4">
          <span className="min-w-0 break-words text-muted-foreground">{text}</span>
          <span className="shrink-0 tabular-nums">{amount}</span>
        </li>
      ))}
    </ul>
  </div>
);

function Lines({ document, money }: { document: SalesDocument; money: (amount: string) => string }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Descripción</TableHead>
          <TableHead className="text-right">Cantidad</TableHead>
          <TableHead className="text-right">Precio</TableHead>
          <TableHead className="text-right">Importe</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {document.lines.map((line) => (
          <TableRow key={line.position}>
            <TableCell className="w-full min-w-44 whitespace-normal">
              {line.description}
              <span className="block text-muted-foreground tabular-nums">
                {line.productId ? line.code : "Sin producto: por revisar"}
              </span>
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {formatQuantity(line.quantity)}
              <span className="block text-muted-foreground">{line.unitName}</span>
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {formatUnitPrice(line.unitPrice, document.currency)}
            </TableCell>
            <TableCell className="text-right font-medium tabular-nums">{money(line.total)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** The movements of a document or a register sale. */
export function StockMoves({ sourceId, branchId, empty }: { sourceId: string; branchId: string; empty: string }) {
  const { api } = useWorkspace();
  const places = useQuery(placesQuery(api));
  const moves = useQuery(documentMovementsQuery(api, sourceId));
  const named = places.data ? namePlaces(places.data.branches, places.data.warehouses, branchId) : [];
  return (
    <Section title="Movimientos de stock">
      {moves.isError ? (
        <ErrorState error={moves.error} onRetry={moves.refetch} />
      ) : !moves.data ? (
        LOADING
      ) : moves.data.length === 0 ? (
        <p className="text-muted-foreground text-sm">{empty}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Producto</TableHead>
              <TableHead>Almacén</TableHead>
              <TableHead className="text-right">Cantidad</TableHead>
              <TableHead className="text-right">Quedó</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {moves.data.map((move) => (
              <TableRow key={move.id}>
                <TableCell className="w-full min-w-44 whitespace-normal">
                  <Link
                    href={`/inventory/stock/${move.product.id}`}
                    className="text-primary underline-offset-4 hover:underline"
                  >
                    {move.product.name}
                  </Link>
                  <span className="block text-muted-foreground">{describeReason(move)}</span>
                </TableCell>
                <TableCell>{named.find(({ id }) => id === move.warehouseId)?.name ?? "—"}</TableCell>
                <TableCell className="text-right tabular-nums">{formatChange(move.quantity)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatQuantity(move.balance)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Section>
  );
}
