"use client";

import { useQuery } from "@tanstack/react-query";
import { formatLimaDateTime } from "@ticketya/shared";
import Link from "next/link";
import { useState } from "react";
import { VoidDialog } from "@/components/collections/void-dialog";
import { BackLink, EmptyState, ErrorState, Item, ItemSection, Notice, PageHeader } from "@/components/common";
import { placesQuery } from "@/components/inventory/places";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatMoney } from "@/lib/amounts";
import { apiErrorStatus, parseResponse } from "@/lib/api";
import { formatDate } from "@/lib/dates";
import { METHODS } from "@/lib/payment";
import { formatPurchase } from "@/lib/purchases";
import { SUPPLIER_PAYMENTS_PATH } from "@/lib/supplier-payments";
import { canSeePurchases, NoPurchases } from "./purchase-list";

export function SupplierPaymentDetail({ id }: { id: string }) {
  const { session } = useWorkspace();
  if (!canSeePurchases(session.roles)) return <NoPurchases />;
  return (
    <>
      <BackLink href={SUPPLIER_PAYMENTS_PATH}>Pagos</BackLink>
      <Detail id={id} />
    </>
  );
}

function Detail({ id }: { id: string }) {
  const { api, session } = useWorkspace();
  const [voiding, setVoiding] = useState(false);
  const places = useQuery(placesQuery(api));
  const { data, error, refetch } = useQuery({
    queryKey: ["supplier-payment", id.toLowerCase()],
    queryFn: async () => (await parseResponse(api["supplier-payments"][":id"].$get({ param: { id } }))).payment,
  });
  const status = apiErrorStatus(error);
  if (status === 404 || status === 400) {
    return (
      <EmptyState
        title="No encontramos este pago"
        description="Puede que el enlace esté incompleto o que sea de una sucursal a la que no tienes acceso."
      />
    );
  }
  // With something on the screen it stays, and so does the form to void it.
  const failure = error ? <ErrorState error={error} onRetry={refetch} /> : null;
  if (!data && failure) return failure;
  if (!data) return <Skeleton className="h-64 w-full" role="status" aria-label="Cargando" />;
  const { supplier, currency, total, method, reference, paidDate, branchId, purchases, voidedAt } = data;
  return (
    <>
      <PageHeader
        title={`Pago de ${formatMoney(total, currency)}`}
        description={`${supplier.name} · ${formatDate(paidDate)}`}
        actions={
          // Only the owner, as in the API: whoever hands over the money must not be able to say that it never went out.
          !voidedAt && session.roles.includes("owner") ? (
            <Button variant="destructive" size="lg" className="h-11 lg:h-9" onClick={() => setVoiding(true)}>
              Anular pago
            </Button>
          ) : null
        }
      />
      <div className="grid gap-4">
        {failure}
        {voidedAt ? (
          <Notice title={`Anulado el ${formatLimaDateTime(voidedAt)}`}>
            <p>Motivo: {data.voidReason}. Vuelves a deber este monto por sus compras.</p>
          </Notice>
        ) : null}
        <ItemSection title="Datos del pago">
          <Item label="Proveedor">
            <Link href={`/suppliers/${supplier.id}`} className="text-primary underline-offset-4 hover:underline">
              {supplier.name}
            </Link>
            <span className="block text-muted-foreground tabular-nums">{supplier.docNumber}</span>
          </Item>
          <Item label="Medio de pago">{METHODS[method]}</Item>
          {reference ? <Item label="N.º de operación">{reference}</Item> : null}
          <Item label="Sucursal">{places.data?.branches.find((branch) => branch.id === branchId)?.name ?? "—"}</Item>
          <Item label="Registrado">{formatLimaDateTime(data.createdAt)}</Item>
        </ItemSection>
        <section aria-label="Compras pagadas" className="overflow-hidden rounded-xl border bg-card shadow-sm">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-full px-3">Compra</TableHead>
                <TableHead className="px-3 text-right">{voidedAt ? "Pagaba" : "Pagó"}</TableHead>
                <TableHead className="px-3 text-right">Debes hoy</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {purchases.map((purchase) => (
                <TableRow key={purchase.id}>
                  <TableCell className="px-3">
                    <Link
                      href={`/purchases/${purchase.id}`}
                      className="font-medium text-primary underline-offset-4 hover:underline"
                    >
                      {formatPurchase(purchase)}
                    </Link>
                  </TableCell>
                  <TableCell className="px-3 text-right tabular-nums">
                    {formatMoney(purchase.amount, currency)}
                  </TableCell>
                  <TableCell className="px-3 text-right tabular-nums">
                    {formatMoney(purchase.balance, currency)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      </div>
      {voiding ? (
        <VoidDialog
          title={`¿Anular el pago de ${formatMoney(total, currency)}?`}
          description={`Volverás a deber este monto a ${supplier.name}. El pago queda en la lista como anulado y no se puede reactivar.`}
          submitLabel="Anular pago"
          send={(json, options) =>
            parseResponse(api["supplier-payments"][":id"].void.$post({ param: { id }, json }, options))
          }
          onClose={() => setVoiding(false)}
        />
      ) : null}
    </>
  );
}
