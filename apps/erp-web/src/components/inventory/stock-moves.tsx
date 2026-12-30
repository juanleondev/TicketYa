"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { ErrorState } from "@/components/common";
import { Section } from "@/components/form/fields";
import { useWorkspace } from "@/components/shell/workspace";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { parseResponse } from "@/lib/api";
import { fetchAllRows } from "@/lib/list";
import { describeReason, formatChange, formatQuantity, namePlaces } from "@/lib/stock";
import { placesQuery } from "./places";

/** What a document moved in the stock. `empty`: what to say when it moved nothing. */
export function StockMoves({ document, empty }: { document: { id: string; branchId: string }; empty: string }) {
  const { api } = useWorkspace();
  const places = useQuery(placesQuery(api));
  const moves = useQuery({
    queryKey: ["document-movements", document.id],
    queryFn: () =>
      fetchAllRows(
        async (page) => {
          const { movements, total } = await parseResponse(
            api.stock.movements.$get({ query: { ...page, sourceId: document.id } }),
          );
          return { rows: movements, total };
        },
        ({ id }) => id,
        {},
      ),
  });
  const named = places.data ? namePlaces(places.data.branches, places.data.warehouses, document.branchId) : [];
  return (
    <Section title="Movimientos de stock">
      {moves.isError ? (
        <ErrorState error={moves.error} onRetry={moves.refetch} />
      ) : !moves.data ? (
        <Skeleton className="h-64 w-full" role="status" aria-label="Cargando" />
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
