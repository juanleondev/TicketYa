"use client";

import { useQuery } from "@tanstack/react-query";
import type { AdjustmentDetail } from "@ticketya/erp-api/schemas/stock-adjustments";
import { formatLimaDateTime } from "@ticketya/shared";
import Link from "next/link";
import type { ReactNode } from "react";
import { BackLink, EmptyState, ErrorState, Item, ItemSection, PageHeader } from "@/components/common";
import { useWorkspace } from "@/components/shell/workspace";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiErrorStatus, parseResponse } from "@/lib/api";
import { formatChange } from "@/lib/stock";
import { ADJUSTMENTS_PATH } from "@/lib/stock-adjustments";
import { canMoveStock } from "@/lib/transfers";

/** Loads one. It never changes, so what was loaded stays good. */
export function AdjustmentLoader({
  id,
  children,
}: {
  id: string;
  children: (adjustment: AdjustmentDetail) => ReactNode;
}) {
  const { api } = useWorkspace();
  const query = useQuery({
    queryKey: ["stock-adjustment", id],
    queryFn: async () => (await parseResponse(api["stock-adjustments"][":id"].$get({ param: { id } }))).adjustment,
    staleTime: Number.POSITIVE_INFINITY,
  });
  if (query.data) return children(query.data);
  // 400: the address was typed or cut, and it is not an id.
  if ([400, 404].includes(apiErrorStatus(query.error) ?? 0)) {
    return <EmptyState title="No encontramos este ajuste" description="Puede ser de una sucursal que no ves." />;
  }
  if (query.isError) return <ErrorState error={query.error} onRetry={query.refetch} />;
  return <Skeleton className="h-64 w-full" role="status" aria-label="Cargando" />;
}

export function AdjustmentDetails({ id }: { id: string }) {
  return (
    <>
      <BackLink href={ADJUSTMENTS_PATH}>Ajustes</BackLink>
      <AdjustmentLoader id={id}>{(adjustment) => <Details adjustment={adjustment} />}</AdjustmentLoader>
    </>
  );
}

function Details({ adjustment }: { adjustment: AdjustmentDetail }) {
  const { session, branch, branches, readOnly } = useWorkspace();
  const { id, number, branchId, warehouse, reason, createdAt, lines } = adjustment;
  const mayCorrect = canMoveStock(session.roles) && !readOnly && branch?.id === branchId;
  return (
    <>
      <PageHeader
        title={`Ajuste ${number}`}
        description={formatLimaDateTime(createdAt)}
        actions={
          mayCorrect ? (
            <Link
              href={`${ADJUSTMENTS_PATH}/new?from=${id}`}
              className={buttonVariants({ variant: "outline", size: "lg" })}
            >
              Corregir con otro ajuste
            </Link>
          ) : null
        }
      />
      <div className="grid gap-4">
        <ItemSection title="Datos">
          <Item label="Almacén">
            {[branches.find((row) => row.id === branchId)?.name, warehouse.name].filter(Boolean).join(", ")}
          </Item>
          <Item label="Motivo">{reason}</Item>
        </ItemSection>
        <section aria-label="Productos" className="overflow-hidden rounded-xl border bg-card shadow-sm">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="px-3">Producto</TableHead>
                <TableHead className="px-3 text-right">Cantidad</TableHead>
                <TableHead className="px-3">Unidad</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.map(({ id, product, quantity }) => (
                <TableRow key={id}>
                  <TableCell className="w-full whitespace-normal px-3">
                    <Link
                      href={`/inventory/stock/${product.id}`}
                      className="font-medium text-primary underline-offset-4 hover:underline"
                    >
                      {product.name}
                    </Link>
                    <span className="block text-muted-foreground tabular-nums">{product.code}</span>
                  </TableCell>
                  <TableCell className="px-3 text-right font-medium tabular-nums">{formatChange(quantity)}</TableCell>
                  <TableCell className="px-3">{product.unit}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      </div>
    </>
  );
}
