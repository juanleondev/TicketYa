"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatLimaDateTime, formatPEN, type UnlistedItem } from "@ticketya/shared";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { adminApi, apiErrorMessage, parseResponse } from "@/lib/api";
import { EmptyState, ErrorState, Field, LoadingRows, PageHeader } from "./common";
import { ProductSearch } from "./product-search";

type StatusFilter = "pending" | "linked" | "confirmed" | "all";

export function UnlistedItemsSection() {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<StatusFilter>("pending");
  const [page, setPage] = useState(1);
  const [linking, setLinking] = useState<UnlistedItem | null>(null);

  const items = useQuery({
    queryKey: ["admin", "unlisted-items", { status, page }],
    queryFn: () =>
      parseResponse(adminApi.api.v1.admin["unlisted-items"].$get({ query: { status, page: String(page) } })),
    placeholderData: (previous) => previous,
  });

  const reconcile = useMutation({
    mutationFn: (input: { id: string; productId: string | null }) =>
      parseResponse(
        adminApi.api.v1.admin["unlisted-items"][":id"].reconcile.$post({
          param: { id: input.id },
          json: { productId: input.productId },
        }),
      ),
    onSuccess: (_data, input) => {
      queryClient.invalidateQueries({ queryKey: ["admin", "unlisted-items"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "sale-notes"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "sale-note"] });
      toast.success(input.productId ? "Ítem vinculado al producto." : "Ítem confirmado tal cual.");
      setLinking(null);
    },
    onError: (error) => toast.error(apiErrorMessage(error, "No se pudo conciliar el ítem.")),
  });

  const totalPages = items.data ? Math.max(1, Math.ceil(items.data.total / items.data.pageSize)) : 1;

  return (
    <>
      <PageHeader
        title="Ítems por conciliar"
        description="Productos que los vendedores escribieron a mano. Vincúlalos a un producto del catálogo o confírmalos tal cual."
      />
      <div className="mb-4 max-w-56">
        <Field label="Estado" htmlFor="u-status">
          <NativeSelect
            id="u-status"
            className="w-full"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as StatusFilter);
              setPage(1);
            }}
          >
            <NativeSelectOption value="pending">Pendientes</NativeSelectOption>
            <NativeSelectOption value="linked">Vinculados</NativeSelectOption>
            <NativeSelectOption value="confirmed">Confirmados</NativeSelectOption>
            <NativeSelectOption value="all">Todos</NativeSelectOption>
          </NativeSelect>
        </Field>
      </div>

      {items.isPending ? <LoadingRows /> : null}
      {items.isError ? <ErrorState error={items.error} onRetry={() => items.refetch()} /> : null}
      {items.data && items.data.items.length === 0 ? (
        <EmptyState
          title={status === "pending" ? "No hay ítems pendientes" : "No hay ítems"}
          description="Todo está al día."
        />
      ) : null}
      {items.data && items.data.items.length > 0 ? (
        <>
          <div className="overflow-x-auto rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Descripción</TableHead>
                  <TableHead className="text-right">Cant.</TableHead>
                  <TableHead className="text-right">P. unit.</TableHead>
                  <TableHead>Nota</TableHead>
                  <TableHead>Vendedor</TableHead>
                  <TableHead>Estado</TableHead>
                  <TableHead className="sr-only">Acciones</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.data.items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell className="whitespace-normal font-medium">{item.description}</TableCell>
                    <TableCell className="text-right tabular-nums">{item.quantity}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatPEN(item.unitPrice)}</TableCell>
                    <TableCell>
                      <span className="font-mono text-xs">
                        {item.series}-{String(item.number).padStart(8, "0")}
                      </span>
                      <br />
                      <span className="text-muted-foreground text-xs">{formatLimaDateTime(item.issuedAt)}</span>
                      {item.saleNoteStatus === "voided" ? (
                        <Badge variant="destructive" className="ml-1">
                          Anulada
                        </Badge>
                      ) : null}
                    </TableCell>
                    <TableCell>{item.sellerName}</TableCell>
                    <TableCell>
                      {item.status === "pending" ? <Badge variant="outline">Pendiente</Badge> : null}
                      {item.status === "linked" ? (
                        <Badge variant="secondary">Vinculado: {item.reconciledProductName}</Badge>
                      ) : null}
                      {item.status === "confirmed" ? <Badge variant="secondary">Confirmado</Badge> : null}
                    </TableCell>
                    <TableCell>
                      <div className="flex gap-2">
                        <Button size="sm" variant="outline" onClick={() => setLinking(item)}>
                          Buscar producto
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={reconcile.isPending}
                          onClick={() => reconcile.mutate({ id: item.id, productId: null })}
                        >
                          Confirmar tal cual
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <div className="mt-3 flex items-center justify-end gap-2 text-sm">
            <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              Anterior
            </Button>
            <span>
              Página {page} de {totalPages}
            </span>
            <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
              Siguiente
            </Button>
          </div>
        </>
      ) : null}

      <Dialog open={linking !== null} onOpenChange={(open) => (open ? undefined : setLinking(null))}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Vincular con un producto</DialogTitle>
            <DialogDescription>Ítem escrito a mano: “{linking?.description}”</DialogDescription>
          </DialogHeader>
          {linking ? (
            <ProductSearch
              initialQuery={linking.description}
              actionLabel="Vincular"
              onSelect={(product) => reconcile.mutate({ id: linking.id, productId: product.id })}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
