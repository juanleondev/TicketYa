"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import type { RegisterSale } from "@ticketya/erp-api/schemas/register-sales";
import { formatLimaDateTime } from "@ticketya/shared";
import Link from "next/link";
import { type ReactNode, useState } from "react";
import { z } from "zod";
import { BackLink, EmptyState, ErrorState, Notice, PageHeader } from "@/components/common";
import { FormError, Section } from "@/components/form/fields";
import { placesQuery } from "@/components/inventory/places";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatMoney, formatQuantity, formatUnitPrice } from "@/lib/amounts";
import { apiErrorStatus, parseResponse } from "@/lib/api";
import { documentNumber, isInvalid } from "@/lib/document-status";
import { DOC_TYPES } from "@/lib/parties";
import {
  canSolve,
  describeStatus,
  LINE_PROBLEMS,
  REGISTER_SALES_PATH,
  requestedName,
  saleNumber,
  toneOf,
} from "@/lib/register-sales";
import { DOCUMENT_TYPES } from "@/lib/sales-document";
import { Row, StockMoves } from "./document-detail";
import { InvoiceSale } from "./invoice-sale";
import { StatusBadge, ToneBadge } from "./status-badge";
import { useSaleChanged } from "./use-sale-changed";

const money = (amount: string) => formatMoney(amount, "PEN");
const link = "text-primary underline-offset-4 hover:underline";

/** A sale of a register as it was made, what the ERP did with it and what is left to do. */
export function RegisterSaleDetail({ id }: { id: string }) {
  const { api } = useWorkspace();
  const isId = z.uuid().safeParse(id).success;
  const query = useQuery({
    // Lower case, as the API gives it.
    queryKey: ["register-sale", id.toLowerCase()],
    queryFn: async () => (await parseResponse(api["register-sales"][":id"].$get({ param: { id } }))).sale,
    enabled: isId,
  });
  return (
    <>
      <BackLink href={REGISTER_SALES_PATH}>Ventas de cajas</BackLink>
      {content()}
    </>
  );

  function content() {
    if (!isId || apiErrorStatus(query.error) === 404) {
      return (
        <EmptyState
          title="No encontramos esta venta"
          description="Puede que el enlace esté incompleto o que sea de una sucursal que no ves."
        />
      );
    }
    // With data, above it: a refresh that fails must not close the dialog that is open.
    if (query.data) {
      return (
        <>
          {query.isError ? (
            <div className="mb-4">
              <ErrorState error={query.error} onRetry={query.refetch} />
            </div>
          ) : null}
          <Detail sale={query.data} />
        </>
      );
    }
    if (query.isError) return <ErrorState error={query.error} onRetry={query.refetch} />;
    return <Skeleton className="h-64 w-full" role="status" aria-label="Cargando" />;
  }
}

function Detail({ sale }: { sale: RegisterSale }) {
  const { api } = useWorkspace();
  const places = useQuery(placesQuery(api));
  const { customer, document } = sale;
  return (
    <>
      <PageHeader
        title={`Nota de venta ${saleNumber(sale)}`}
        description={sale.soldAt ? `Vendida el ${formatLimaDateTime(sale.soldAt)}` : undefined}
        actions={<ToneBadge tone={toneOf(sale)}>{describeStatus(sale)}</ToneBadge>}
      />
      <div className="grid gap-4">
        <WhatIsLeft sale={sale} />
        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="grid min-w-0 gap-4">
            {sale.items.length > 0 ? (
              <Section title="Productos">
                <Items sale={sale} />
              </Section>
            ) : null}
            {sale.branchId ? (
              <StockMoves sourceId={sale.saleNoteId} branchId={sale.branchId} empty="Esta venta no movió stock." />
            ) : null}
          </div>
          <div className="grid gap-4">
            <Section title="Resumen">
              <dl className="grid gap-1.5 text-sm">
                <Row label="Cliente en la caja">
                  {customer?.name || customer?.docNumber ? (
                    <>
                      {customer.name}
                      {customer.docNumber ? (
                        <span className="block text-muted-foreground tabular-nums">
                          {customer.docType ? docTypeName(customer.docType) : null} {customer.docNumber}
                        </span>
                      ) : null}
                    </>
                  ) : (
                    "Sin datos del cliente"
                  )}
                </Row>
                <Row label="Tienda">{sale.store.name}</Row>
                <Row label="Sucursal">
                  {sale.branchId
                    ? (places.data?.branches.find(({ id }) => id === sale.branchId)?.name ?? "—")
                    : "Ninguna"}
                </Row>
                {sale.register ? <Row label="Caja">{sale.register}</Row> : null}
                {sale.seller ? <Row label="Vendedor">{sale.seller}</Row> : null}
                {sale.note ? <Row label="Nota">{sale.note}</Row> : null}
                {sale.total ? (
                  <>
                    {Number(sale.discount) > 0 ? <Row label="Descuento">{money(sale.discount ?? "0")}</Row> : null}
                    <Row label="Total">
                      <span className="font-semibold text-2xl text-primary tabular-nums">{money(sale.total)}</span>
                    </Row>
                  </>
                ) : null}
              </dl>
            </Section>
            <Section title="Comprobante">
              <dl className="grid gap-1.5 text-sm">
                <Row label="El cliente pidió">{sale.requestedDocument ? requestedName(sale) : "Ninguno"}</Row>
                {document ? (
                  <Row label={DOCUMENT_TYPES[document.type]}>
                    <Link href={`/sales/${document.id}`} className={`mr-2 font-medium tabular-nums ${link}`}>
                      {documentNumber(document)}
                    </Link>
                    <StatusBadge status={document.status} />
                  </Row>
                ) : null}
              </dl>
            </Section>
            {sale.payments.length > 0 ? (
              <Section title="Pagos">
                <dl className="grid gap-1.5 text-sm tabular-nums">
                  {sale.payments.map(({ methodName, amount, reference }, index) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: they never change, and two may be equal.
                    <Row key={index} label={[methodName, reference && `N.º ${reference}`].filter(Boolean).join(" · ")}>
                      {money(amount)}
                    </Row>
                  ))}
                </dl>
              </Section>
            ) : null}
          </div>
        </div>
      </div>
    </>
  );
}

const docTypeName = (docType: string) => DOC_TYPES[docType as keyof typeof DOC_TYPES] ?? docType;

/** Why the sale is not finished, and what to do about it. Nothing when it is. */
function WhatIsLeft({ sale }: { sale: RegisterSale }) {
  const { session } = useWorkspace();
  const solves = canSolve(sale, session);
  const name = requestedName(sale).toLowerCase();
  const notices: ReactNode[] = [];
  if (sale.status === "waiting") {
    notices.push(
      <Notice key="waiting" title="Todavía no descuenta stock">
        <p>
          La tienda «{sale.store.name}» no está enlazada con una sucursal.{" "}
          {session.roles.includes("owner") ? (
            <Link href="/settings/branches" className={link}>
              Enlázala en Configuración
            </Link>
          ) : (
            "Pídele al dueño que la enlace"
          )}{" "}
          y se descuenta solo.
        </p>
        {solves ? <Retry sale={sale} /> : null}
      </Notice>,
    );
  }
  if (sale.status === "awaiting_sale") {
    notices.push(
      <Notice key="awaiting" title="Solo llegó su anulación">
        La venta todavía no llega de TicketYa. Cuando llegue quedará anulada, sin mover stock.
      </Notice>,
    );
  }
  if (sale.status === "to_invoice" && sale.requestedDocument) {
    const { documentProblem } = sale;
    notices.push(
      <Notice
        key="document"
        title={documentProblem ? `No se pudo emitir la ${name}` : `La ${name} todavía no se emite`}
      >
        {documentProblem ? <p>{documentProblem.message}</p> : null}
        {documentProblem?.code === "other" || !documentProblem ? (
          <p>La volvemos a intentar varias veces al día.</p>
        ) : null}
        {/* Another customer or type gives the same amounts. */}
        {solves && documentProblem?.code !== "amounts" ? <InvoiceSale sale={sale} /> : null}
      </Notice>,
    );
  }
  if (sale.void) {
    notices.push(
      <Notice
        key="void"
        title={`Anulada en caja el ${formatLimaDateTime(sale.void.at)}${sale.void.by ? ` por ${sale.void.by}` : ""}`}
      >
        <p>Motivo: {sale.void.reason}</p>
        {sale.status === "void_pending" ? (
          <>
            <p>{describeOpenVoid(sale.document?.status)}</p>
            {sale.documentProblem ? <p className="font-medium">{sale.documentProblem.message}</p> : null}
            {sale.documentProblem?.code === "other" ? <p>La volvemos a intentar varias veces al día.</p> : null}
          </>
        ) : null}
      </Notice>,
    );
  }
  if (sale.needsReview) {
    notices.push(
      <Notice key="items" title="Tiene ítems que no descontaron stock">
        Los que se escribieron a mano se enlazan con su producto en TicketYa, en Ítems por conciliar. Su stock se
        descuenta solo.
      </Notice>,
    );
  }
  return notices.length > 0 ? notices : null;
}

/** Its goods are still out: what the void waits for. */
function describeOpenVoid(status: NonNullable<RegisterSale["document"]>["status"] | undefined): string {
  if (status === "accepted") {
    return "Su comprobante sigue siendo válido en SUNAT. Su mercadería vuelve sola al stock cuando SUNAT acepte la nota de crédito o la anulación.";
  }
  if (status && isInvalid(status))
    return "Su comprobante ya no es válido. Su mercadería vuelve sola al stock en un momento.";
  return "SUNAT todavía no acepta su comprobante. Cuando lo acepte, su nota de crédito se emite sola, y después su mercadería vuelve al stock.";
}

function Retry({ sale }: { sale: RegisterSale }) {
  const { api } = useWorkspace();
  const { show, refresh } = useSaleChanged();
  const [done, setDone] = useState(false);
  const retry = useMutation({
    mutationFn: async () =>
      (await parseResponse(api["register-sales"][":id"].retry.$post({ param: { id: sale.id } }))).sale,
    onSuccess: (after) => {
      setDone(true);
      return show(after);
    },
    // It may have been settled meanwhile, or by this try whose answer was lost.
    onError: () => refresh(sale.id),
  });
  return (
    <div className="mt-2 grid justify-items-start gap-2">
      <Button
        variant="outline"
        size="lg"
        className="h-11 lg:h-9"
        disabled={retry.isPending || done}
        onClick={() => retry.mutate()}
      >
        Reintentar ahora
      </Button>
      <FormError error={retry.error} />
    </div>
  );
}

function Items({ sale }: { sale: RegisterSale }) {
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
        {sale.items.map((item) => (
          <TableRow key={item.id}>
            <TableCell className="w-full min-w-44 whitespace-normal">
              {item.productId ? (
                <Link href={`/inventory/stock/${item.productId}`} className={link}>
                  {item.description}
                </Link>
              ) : (
                item.description
              )}
              {item.problem && !sale.void ? (
                <span className="block text-warning">{LINE_PROBLEMS[item.problem]}</span>
              ) : null}
            </TableCell>
            <TableCell className="text-right tabular-nums">{formatQuantity(item.quantity)}</TableCell>
            <TableCell className="text-right tabular-nums">{formatUnitPrice(item.unitPrice, "PEN")}</TableCell>
            <TableCell className="text-right font-medium tabular-nums">
              {money(item.total)}
              {Number(item.discount) > 0 ? (
                <span className="block font-normal text-muted-foreground">Descuento {money(item.discount)}</span>
              ) : null}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
