"use client";

import { useQuery } from "@tanstack/react-query";
import { formatLimaDateTime } from "@ticketya/shared";
import Link from "next/link";
import { useState } from "react";
import { BackLink, EmptyState, ErrorState, Item, ItemSection, Notice, PageHeader } from "@/components/common";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatMoney } from "@/lib/amounts";
import { apiErrorStatus, parseResponse } from "@/lib/api";
import { canSeeDebts, documentName, REFUNDS_PATH, statementPath } from "@/lib/collections";
import { formatDate } from "@/lib/dates";
import { METHODS } from "@/lib/payment";
import { VoidDialog } from "./void-dialog";

export function RefundDetail({ id }: { id: string }) {
  const { session } = useWorkspace();
  return (
    <>
      <div className="print:hidden">
        <BackLink href={REFUNDS_PATH}>Devoluciones</BackLink>
      </div>
      {canSeeDebts(session.roles) ? (
        <Detail id={id} />
      ) : (
        <EmptyState title="No tienes acceso a las cobranzas" description="Pídeselo al dueño del negocio." />
      )}
    </>
  );
}

function Detail({ id }: { id: string }) {
  const { api, session } = useWorkspace();
  const [voiding, setVoiding] = useState(false);
  const { data, error, refetch } = useQuery({
    queryKey: ["refund", id.toLowerCase()],
    queryFn: async () => (await parseResponse(api.refunds[":id"].$get({ param: { id } }))).refund,
  });
  const status = apiErrorStatus(error);
  if (status === 404 || status === 400) {
    return <EmptyState title="No encontramos esta devolución" description="Puede que el enlace esté incompleto." />;
  }
  // With something on the screen it stays, and so does the form to void it.
  const failure = error ? <ErrorState error={error} onRetry={refetch} /> : null;
  if (!data && failure) return failure;
  if (!data) return <Skeleton className="h-64 w-full" role="status" aria-label="Cargando" />;
  const { customer, currency, reference, creditNote, voidedAt } = data;
  const amount = formatMoney(data.amount, currency);
  return (
    <>
      <PageHeader
        title={`Devolución de ${amount}`}
        description={`${customer?.name ?? "Sin cliente"} · ${formatDate(data.refundedDate)}`}
        actions={
          !voidedAt && session.roles.includes("owner") ? (
            <Button
              variant="destructive"
              size="lg"
              className="h-11 lg:h-9 print:hidden"
              onClick={() => setVoiding(true)}
            >
              Anular devolución
            </Button>
          ) : null
        }
      />
      <div className="grid gap-4">
        {failure}
        {voidedAt ? (
          <Notice title={`Anulada el ${formatLimaDateTime(voidedAt)}`}>
            <p>Motivo: {data.voidReason}. Este monto volvió a estar por devolver.</p>
          </Notice>
        ) : null}
        <ItemSection title="Datos de la devolución">
          <Item label="Cliente">
            {customer ? (
              <>
                <Link href={statementPath(customer.id)} className="text-primary underline-offset-4 hover:underline">
                  {customer.name}
                </Link>
                <span className="block text-muted-foreground tabular-nums">{customer.docNumber}</span>
              </>
            ) : (
              "Sin cliente"
            )}
          </Item>
          <Item label="Por">{creditNote ? documentName(creditNote) : "Venta anulada"}</Item>
          <Item label="Venta">{documentName(data.sale)}</Item>
          <Item label="Medio de pago">{METHODS[data.method]}</Item>
          {reference ? <Item label="N.º de operación">{reference}</Item> : null}
          <Item label="Sucursal">{data.branchName}</Item>
          <Item label="Registrada">{formatLimaDateTime(data.createdAt)}</Item>
        </ItemSection>
      </div>
      {voiding ? (
        <VoidDialog
          title={`¿Anular la devolución de ${amount}?`}
          description="El monto volverá a estar por devolver. La devolución queda en la lista como anulada y no se puede reactivar."
          submitLabel="Anular devolución"
          send={(json, options) => parseResponse(api.refunds[":id"].void.$post({ param: { id }, json }, options))}
          onClose={() => setVoiding(false)}
        />
      ) : null}
    </>
  );
}
