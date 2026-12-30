"use client";

import { useQuery } from "@tanstack/react-query";
import type { Collection } from "@ticketya/erp-api/schemas/collections";
import { formatLimaDateTime } from "@ticketya/shared";
import Link from "next/link";
import { useState } from "react";
import { BackLink, EmptyState, ErrorState, Item, ItemSection, Notice, PageHeader } from "@/components/common";
import { FormDialog, TextField } from "@/components/form/fields";
import { useSave } from "@/components/form/save-dialog";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatMoney } from "@/lib/amounts";
import { apiErrorStatus, parseResponse } from "@/lib/api";
import { COLLECTION_METHODS, canSeeDebts, documentName, PAYMENTS_PATH, statementPath } from "@/lib/collections";
import { formatDate } from "@/lib/dates";
import { text } from "@/lib/forms";
import { useSaveKey } from "@/lib/save-key";

export function PaymentDetail({ id }: { id: string }) {
  const { session } = useWorkspace();
  return (
    <>
      <div className="print:hidden">
        <BackLink href={PAYMENTS_PATH}>Cobros</BackLink>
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
    queryKey: ["collection", id.toLowerCase()],
    queryFn: async () => (await parseResponse(api.collections[":id"].$get({ param: { id } }))).collection,
  });
  const status = apiErrorStatus(error);
  if (status === 404 || status === 400) {
    return <EmptyState title="No encontramos este cobro" description="Puede que el enlace esté incompleto." />;
  }
  // With something on the screen it stays, and so does the form to void it.
  const failure = error ? <ErrorState error={error} onRetry={refetch} /> : null;
  if (!data && failure) return failure;
  if (!data) return <Skeleton className="h-64 w-full" role="status" aria-label="Cargando" />;
  const { customer, currency, total, method, reference, receivedDate, branchName, documents, voidedAt } = data;
  return (
    <>
      <PageHeader
        title={`Cobro de ${formatMoney(total, currency)}`}
        description={`${customer.name} · ${formatDate(receivedDate)}`}
        actions={
          // Only the owner, as in the API: whoever takes the money must not be able to say that it never came.
          !voidedAt && session.roles.includes("owner") ? (
            <Button
              variant="destructive"
              size="lg"
              className="h-11 lg:h-9 print:hidden"
              onClick={() => setVoiding(true)}
            >
              Anular cobro
            </Button>
          ) : null
        }
      />
      <div className="grid gap-4">
        {failure}
        {voidedAt ? (
          <Notice title={`Anulado el ${formatLimaDateTime(voidedAt)}`}>
            <p>Motivo: {data.voidReason}. Sus comprobantes volvieron a deber este monto.</p>
          </Notice>
        ) : null}
        <ItemSection title="Datos del cobro">
          <Item label="Cliente">
            <Link href={statementPath(customer.id)} className="text-primary underline-offset-4 hover:underline">
              {customer.name}
            </Link>
            <span className="block text-muted-foreground tabular-nums">{customer.docNumber}</span>
          </Item>
          <Item label="Medio de pago">{COLLECTION_METHODS[method]}</Item>
          {reference ? <Item label="N.º de operación">{reference}</Item> : null}
          <Item label="Sucursal">{branchName}</Item>
          <Item label="Registrado">{formatLimaDateTime(data.createdAt)}</Item>
        </ItemSection>
        <section aria-label="Comprobantes" className="overflow-hidden rounded-xl border bg-card shadow-sm">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-full px-3">Comprobante</TableHead>
                <TableHead className="px-3 text-right">{voidedAt ? "Pagaba" : "Pagó"}</TableHead>
                <TableHead className="px-3 text-right">Debe hoy</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {documents.map((document) => (
                <TableRow key={document.id}>
                  <TableCell className="px-3 font-medium">{documentName(document)}</TableCell>
                  <TableCell className="px-3 text-right tabular-nums">
                    {formatMoney(document.amount, currency)}
                  </TableCell>
                  <TableCell className="px-3 text-right tabular-nums">
                    {formatMoney(document.balance, currency)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      </div>
      {voiding ? <VoidDialog collection={data} onClose={() => setVoiding(false)} /> : null}
    </>
  );
}

function VoidDialog({
  collection: { id, total, currency, customer },
  onClose,
}: {
  collection: Collection;
  onClose: () => void;
}) {
  const { api } = useWorkspace();
  const saveKey = useSaveKey();
  const save = useSave((data) => {
    const json = { reason: text(data, "reason") };
    return parseResponse(api.collections[":id"].void.$post({ param: { id }, json }, saveKey(json)));
  }, onClose);
  return (
    <FormDialog
      title={`¿Anular el cobro de ${formatMoney(total, currency)}?`}
      description={`${customer.name} volverá a deber este monto. El cobro queda en la lista como anulado y no se puede reactivar.`}
      submitLabel="Anular cobro"
      destructive
      {...save}
    >
      <TextField
        name="reason"
        label="Motivo"
        required
        maxLength={300}
        pattern="\s*\S.*\S.*\S\s*"
        title="Escribe al menos 3 letras."
      />
    </FormDialog>
  );
}
