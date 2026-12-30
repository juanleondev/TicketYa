"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatLimaDateTime, type SaleNoteStatus } from "@ticketya/shared";
import { DownloadIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { adminApi, apiErrorMessage, apiErrorStatus, parseResponse } from "@/lib/api";
import { cn } from "@/lib/utils";
import { EmptyState, ErrorState, Field, LoadingRows, limaToday, PageHeader, Spinner } from "./common";
import { useSellers, useStores } from "./queries";
import { StoreFilter, StoresError, storeLabel, useStoreOptions } from "./store-filter";

export function ExportsSection() {
  const queryClient = useQueryClient();
  const sellers = useSellers();
  const stores = useStoreOptions();
  const manyStores = stores.length > 0;
  // Before the stores are known, an export could take the notes of a store nobody chose.
  const storesLoaded = useStores().data !== undefined;
  const [from, setFrom] = useState(() => limaToday(-6));
  const [to, setTo] = useState(() => limaToday());
  const [storeId, setStoreId] = useState("");
  const [sellerId, setSellerId] = useState("");
  const [status, setStatus] = useState<"" | SaleNoteStatus>("");
  const [onlyNotExported, setOnlyNotExported] = useState(true);

  const exportsList = useQuery({
    queryKey: ["admin", "exports"],
    queryFn: () => parseResponse(adminApi.api.v1.admin.exports.$get()),
  });

  const create = useMutation({
    mutationFn: () =>
      parseResponse(
        adminApi.api.v1.admin.exports.$post({
          json: {
            from,
            to,
            onlyNotExported,
            ...(storeId ? { storeId } : {}),
            ...(sellerId ? { sellerId } : {}),
            ...(status ? { status } : {}),
          },
        }),
      ),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["admin", "exports"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "sale-notes"] });
      toast.success(`Exportación lista: ${data.exportBatch.noteCount} notas.`);
    },
    onError: (error) => toast.error(apiErrorMessage(error, "No se pudo generar la exportación.")),
  });

  const exportedStore = (id: string | null | undefined) => {
    const store = stores.find((s) => s.id === id);
    return store ? storeLabel(store) : id ? "—" : "Todas";
  };
  const rangeInvalid = !from || !to || from > to;

  return (
    <>
      <PageHeader
        title="Exportaciones"
        description="Genera un archivo de Excel con notas, ítems y pagos para tu contabilidad."
      />

      <StoresError />
      <Card className="mb-6">
        <CardHeader>
          <CardTitle>Nueva exportación</CardTitle>
          <CardDescription>Las fechas son días en hora de Lima, ambos incluidos.</CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!rangeInvalid) create.mutate();
            }}
          >
            <Field label="Desde" htmlFor="x-from">
              <Input
                id="x-from"
                type="date"
                required
                value={from}
                max={to || undefined}
                onChange={(e) => setFrom(e.target.value)}
              />
            </Field>
            <Field label="Hasta" htmlFor="x-to">
              <Input
                id="x-to"
                type="date"
                required
                value={to}
                min={from || undefined}
                onChange={(e) => setTo(e.target.value)}
              />
            </Field>
            {manyStores ? <StoreFilter id="x-store" stores={stores} value={storeId} onChange={setStoreId} /> : null}
            <Field label="Vendedor" htmlFor="x-seller">
              <NativeSelect
                id="x-seller"
                className="w-full"
                value={sellerId}
                onChange={(e) => setSellerId(e.target.value)}
              >
                <NativeSelectOption value="">Todos</NativeSelectOption>
                {sellers.data?.sellers.map((s) => (
                  <NativeSelectOption key={s.id} value={s.id}>
                    {s.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            <Field label="Estado" htmlFor="x-status">
              <NativeSelect
                id="x-status"
                className="w-full"
                value={status}
                onChange={(e) => setStatus(e.target.value as "" | SaleNoteStatus)}
              >
                <NativeSelectOption value="">Todos</NativeSelectOption>
                <NativeSelectOption value="issued">Emitidas</NativeSelectOption>
                <NativeSelectOption value="voided">Anuladas</NativeSelectOption>
              </NativeSelect>
            </Field>
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <input
                type="checkbox"
                className="size-4"
                checked={onlyNotExported}
                onChange={(e) => setOnlyNotExported(e.target.checked)}
              />
              Solo notas que aún no se han exportado
            </label>
            <div className="sm:col-span-2 lg:col-span-4">
              <Button type="submit" disabled={rangeInvalid || create.isPending || !storesLoaded}>
                {create.isPending ? <Spinner /> : null}
                Generar Excel
              </Button>
              {create.isError && apiErrorStatus(create.error) === 422 ? (
                <p className="mt-2 text-muted-foreground text-sm">
                  No hay notas ni movimientos de caja que coincidan con estos filtros.
                </p>
              ) : null}
            </div>
          </form>
        </CardContent>
      </Card>

      <h2 className="mb-2 font-medium">Exportaciones anteriores</h2>
      {exportsList.isPending ? <LoadingRows /> : null}
      {exportsList.isError ? <ErrorState error={exportsList.error} onRetry={() => exportsList.refetch()} /> : null}
      {exportsList.data && exportsList.data.exports.length === 0 ? (
        <EmptyState title="Aún no hay exportaciones" description="Genera la primera con el formulario de arriba." />
      ) : null}
      {exportsList.data && exportsList.data.exports.length > 0 ? (
        <div className="overflow-x-auto rounded-xl border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Creada</TableHead>
                <TableHead>Rango</TableHead>
                {manyStores ? <TableHead>Tienda</TableHead> : null}
                <TableHead className="text-right">Notas</TableHead>
                <TableHead>Solicitada por</TableHead>
                <TableHead>Estado</TableHead>
                <TableHead className="sr-only">Descarga</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {exportsList.data.exports.map((batch) => (
                <TableRow key={batch.id}>
                  <TableCell>{formatLimaDateTime(batch.createdAt)}</TableCell>
                  <TableCell>
                    {batch.filters.from} a {batch.filters.to}
                  </TableCell>
                  {manyStores ? <TableCell>{exportedStore(batch.filters.storeId)}</TableCell> : null}
                  <TableCell className="text-right tabular-nums">{batch.noteCount}</TableCell>
                  <TableCell>{batch.requestedByName ?? "—"}</TableCell>
                  <TableCell>
                    {batch.status === "ready" ? <Badge variant="secondary">Lista</Badge> : null}
                    {batch.status === "pending" ? <Badge variant="outline">Generando</Badge> : null}
                    {batch.status === "failed" ? <Badge variant="destructive">Falló</Badge> : null}
                  </TableCell>
                  <TableCell>
                    {batch.status === "ready" ? (
                      <a
                        // Same-origin path: `$url()` needs an absolute base URL, which this client lacks.
                        href={`/api/v1/admin/exports/${encodeURIComponent(batch.id)}/download`}
                        download={batch.fileName}
                        className={cn(buttonVariants({ variant: "outline", size: "sm" }))}
                      >
                        <DownloadIcon /> Descargar
                      </a>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
    </>
  );
}
