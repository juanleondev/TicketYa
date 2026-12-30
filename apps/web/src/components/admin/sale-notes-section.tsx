"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatLimaDateTime, formatPEN, type SaleNoteStatus, type SaleNoteStoreTotal } from "@ticketya/shared";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { adminApi, apiErrorMessage, parseResponse } from "@/lib/api";
import { cn } from "@/lib/utils";
import { EmptyState, ErrorState, Field, LoadingRows, limaToday, PageHeader, Spinner } from "./common";
import { CASH_SUMMARY_KEY, useSellers } from "./queries";
import { StoreFilter, StoresError, useStoreOptions } from "./store-filter";

export const DOC_LABEL = { dni: "DNI", ruc: "RUC", ce: "CE", passport: "Pasaporte" } as const;

function StatusBadge({ status }: { status: SaleNoteStatus }) {
  return status === "voided" ? (
    <Badge variant="destructive">Anulada</Badge>
  ) : (
    <Badge variant="secondary">Emitida</Badge>
  );
}

export function SaleNotesSection() {
  const [from, setFrom] = useState(() => limaToday(-6));
  const [to, setTo] = useState(() => limaToday());
  const [storeId, setStoreId] = useState("");
  const [sellerId, setSellerId] = useState("");
  const [status, setStatus] = useState<"" | SaleNoteStatus>("");
  const [exported, setExported] = useState<"" | "yes" | "no">("");
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const sellers = useSellers();
  const stores = useStoreOptions();
  const manyStores = stores.length > 0;

  const rangeInvalid = Boolean(from && to && from > to);
  const notes = useQuery({
    queryKey: ["admin", "sale-notes", { from, to, storeId, sellerId, status, exported, page }],
    queryFn: () =>
      parseResponse(
        adminApi.api.v1.admin["sale-notes"].$get({
          query: {
            page: String(page),
            ...(from ? { from } : {}),
            ...(to ? { to } : {}),
            ...(storeId ? { storeId } : {}),
            ...(sellerId ? { sellerId } : {}),
            ...(status ? { status } : {}),
            ...(exported ? { exported } : {}),
          },
        }),
      ),
    enabled: !rangeInvalid,
    placeholderData: (previous) => previous,
  });

  const resetPage =
    <T,>(setter: (value: T) => void) =>
    (value: T) => {
      setter(value);
      setPage(1);
    };
  const totalPages = notes.data ? Math.max(1, Math.ceil(notes.data.total / notes.data.pageSize)) : 1;

  return (
    <>
      <PageHeader
        title="Notas de venta"
        description="Ventas emitidas desde tus cajas. Las fechas son días en hora de Lima."
      />

      <form
        className={cn(
          "mb-4 grid gap-3 sm:grid-cols-2",
          manyStores ? "lg:grid-cols-3 xl:grid-cols-6" : "lg:grid-cols-5",
        )}
        onSubmit={(e) => e.preventDefault()}
      >
        <Field label="Desde" htmlFor="f-from">
          <Input
            id="f-from"
            type="date"
            value={from}
            max={to || undefined}
            onChange={(e) => resetPage(setFrom)(e.target.value)}
          />
        </Field>
        <Field label="Hasta" htmlFor="f-to">
          <Input
            id="f-to"
            type="date"
            value={to}
            min={from || undefined}
            onChange={(e) => resetPage(setTo)(e.target.value)}
          />
        </Field>
        {manyStores ? (
          <StoreFilter id="f-store" stores={stores} value={storeId} onChange={resetPage(setStoreId)} />
        ) : null}
        <Field label="Vendedor" htmlFor="f-seller">
          <NativeSelect
            id="f-seller"
            className="w-full"
            value={sellerId}
            onChange={(e) => resetPage(setSellerId)(e.target.value)}
          >
            <NativeSelectOption value="">Todos</NativeSelectOption>
            {sellers.data?.sellers.map((s) => (
              <NativeSelectOption key={s.id} value={s.id}>
                {s.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Estado" htmlFor="f-status">
          <NativeSelect
            id="f-status"
            className="w-full"
            value={status}
            onChange={(e) => resetPage(setStatus)(e.target.value as "" | SaleNoteStatus)}
          >
            <NativeSelectOption value="">Todos</NativeSelectOption>
            <NativeSelectOption value="issued">Emitidas</NativeSelectOption>
            <NativeSelectOption value="voided">Anuladas</NativeSelectOption>
          </NativeSelect>
        </Field>
        <Field label="Exportación" htmlFor="f-exported">
          <NativeSelect
            id="f-exported"
            className="w-full"
            value={exported}
            onChange={(e) => resetPage(setExported)(e.target.value as "" | "yes" | "no")}
          >
            <NativeSelectOption value="">Todas</NativeSelectOption>
            <NativeSelectOption value="no">Sin exportar</NativeSelectOption>
            <NativeSelectOption value="yes">Exportadas</NativeSelectOption>
          </NativeSelect>
        </Field>
      </form>

      <StoresError />
      {rangeInvalid ? (
        <p role="alert" className="mb-4 text-destructive text-sm">
          La fecha inicial no puede ser posterior a la final.
        </p>
      ) : null}

      {notes.isPending && !rangeInvalid ? <LoadingRows /> : null}
      {notes.isError ? <ErrorState error={notes.error} onRetry={() => notes.refetch()} /> : null}
      {notes.data && notes.data.saleNotes.length === 0 ? (
        <EmptyState title="No hay notas de venta" description="Prueba con otro rango de fechas o quita algún filtro." />
      ) : null}
      {notes.data && notes.data.saleNotes.length > 0 ? (
        <>
          {manyStores ? (
            <StoreTotals totals={notes.data.storeTotals} showAll={storeId === ""} stale={notes.isPlaceholderData} />
          ) : null}
          <div className="overflow-x-auto rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Número</TableHead>
                  <TableHead>Fecha</TableHead>
                  {manyStores ? <TableHead>Tienda</TableHead> : null}
                  <TableHead>Vendedor</TableHead>
                  <TableHead>Cliente</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead>Estado</TableHead>
                  <TableHead className="sr-only">Acciones</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {notes.data.saleNotes.map((note) => (
                  <TableRow key={note.id}>
                    <TableCell className="font-mono">
                      {note.series}-{String(note.number).padStart(8, "0")}
                    </TableCell>
                    <TableCell>{formatLimaDateTime(note.issuedAt)}</TableCell>
                    {manyStores ? <TableCell>{note.storeName}</TableCell> : null}
                    <TableCell>{note.sellerName}</TableCell>
                    <TableCell>{note.customerName ?? "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatPEN(note.total)}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        <StatusBadge status={note.status} />
                        {note.exportedAt ? <Badge variant="outline">Exportada</Badge> : null}
                        {note.hasPendingUnlisted ? <Badge variant="outline">Por conciliar</Badge> : null}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Button variant="outline" size="sm" onClick={() => setSelectedId(note.id)}>
                        Ver detalle
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <div className="mt-3 flex items-center justify-between gap-2 text-sm">
            <span className="text-muted-foreground">
              {notes.data.total} {notes.data.total === 1 ? "nota" : "notas"}
            </span>
            <div className="flex items-center gap-2">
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
          </div>
        </>
      ) : null}

      <SaleNoteDialog id={selectedId} showStore={manyStores} onClose={() => setSelectedId(null)} />
    </>
  );
}

/** Sales of each store with the current filters, on every page of the list. */
function StoreTotals({
  totals,
  showAll,
  stale,
}: {
  totals: SaleNoteStoreTotal[];
  showAll: boolean;
  /** The totals are still those of the previous filters: hidden in place, so none gets a wrong label. */
  stale: boolean;
}) {
  const cards = totals.map((t) => ({ key: t.storeId, name: t.storeName, count: t.issuedCount, total: t.issuedTotal }));
  if (showAll) {
    cards.push({
      key: "all",
      name: "Todas las tiendas",
      count: totals.reduce((sum, t) => sum + t.issuedCount, 0),
      total: totals.reduce((sum, t) => sum + t.issuedTotal, 0),
    });
  }
  return (
    <section aria-label="Total por tienda" className={cn("mb-4", stale && "invisible")}>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map((card) => (
          <li key={card.key} className={cn("rounded-xl border p-3", card.key === "all" && "bg-muted/60")}>
            <p className="text-muted-foreground text-sm">{card.name}</p>
            <p className="font-semibold text-lg tabular-nums">{formatPEN(card.total)}</p>
            <p className="text-muted-foreground text-xs">
              {card.count} {card.count === 1 ? "nota emitida" : "notas emitidas"}
            </p>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-muted-foreground text-xs">Con los filtros elegidos. Las notas anuladas no suman.</p>
    </section>
  );
}

function SaleNoteDialog({ id, showStore, onClose }: { id: string | null; showStore: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState("");

  const detail = useQuery({
    queryKey: ["admin", "sale-note", id],
    queryFn: () => parseResponse(adminApi.api.v1.admin["sale-notes"][":id"].$get({ param: { id: id ?? "" } })),
    enabled: id !== null,
  });

  const voidNote = useMutation({
    mutationFn: () =>
      parseResponse(
        adminApi.api.v1.admin["sale-notes"][":id"].void.$post({
          param: { id: id ?? "" },
          json: { reason: reason.trim() },
        }),
      ),
    onSuccess: (data) => {
      queryClient.setQueryData(["admin", "sale-note", id], data);
      queryClient.invalidateQueries({ queryKey: ["admin", "sale-notes"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "unlisted-items"] });
      queryClient.invalidateQueries({ queryKey: CASH_SUMMARY_KEY });
      toast.success("Nota de venta anulada.");
      setVoiding(false);
      setReason("");
    },
    onError: (error) => toast.error(apiErrorMessage(error, "No se pudo anular la nota.")),
  });

  function close() {
    setVoiding(false);
    setReason("");
    onClose();
  }

  const note = detail.data?.saleNote;

  return (
    <Dialog open={id !== null} onOpenChange={(open) => (open ? undefined : close())}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {note ? `Nota ${note.series}-${String(note.number).padStart(8, "0")}` : "Nota de venta"}
          </DialogTitle>
          <DialogDescription>
            {note
              ? [formatLimaDateTime(note.issuedAt), showStore && note.storeName, note.registerName, note.sellerName]
                  .filter(Boolean)
                  .join(" · ")
              : "Cargando detalle"}
          </DialogDescription>
        </DialogHeader>

        {detail.isPending ? <LoadingRows rows={3} /> : null}
        {detail.isError ? <ErrorState error={detail.error} onRetry={() => detail.refetch()} /> : null}

        {note ? (
          <div className="grid gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={note.status} />
              {note.exportedAt ? (
                <Badge variant="outline">Exportada {formatLimaDateTime(note.exportedAt)}</Badge>
              ) : null}
              {note.requestedDocument ? (
                <Badge variant="outline">{note.requestedDocument === "factura" ? "Factura" : "Boleta"} pedida</Badge>
              ) : null}
              {note.customerName || note.customerDocNumber ? (
                <span className="text-sm">
                  Cliente: {note.customerName ?? ""}{" "}
                  {note.customerDocType && note.customerDocNumber
                    ? `(${DOC_LABEL[note.customerDocType]} ${note.customerDocNumber})`
                    : ""}
                </span>
              ) : null}
            </div>

            {note.status === "voided" ? (
              <p className="rounded-lg bg-destructive/10 p-2 text-destructive text-sm">
                Anulada{note.voidedAt ? ` el ${formatLimaDateTime(note.voidedAt)}` : ""}
                {note.voidedByName ? ` por ${note.voidedByName}` : ""}. Motivo: {note.voidReason}
              </p>
            ) : null}

            <div className="overflow-x-auto rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Descripción</TableHead>
                    <TableHead className="text-right">Cant.</TableHead>
                    <TableHead className="text-right">P. unit.</TableHead>
                    <TableHead className="text-right">Dscto.</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {note.items.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell className="whitespace-normal">
                        {item.description}
                        {item.isUnlisted ? (
                          <Badge variant="outline" className="ml-2">
                            {item.reconciledAt
                              ? item.reconciledProductName
                                ? `Vinculado: ${item.reconciledProductName}`
                                : "Confirmado"
                              : "Por conciliar"}
                          </Badge>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{item.quantity}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatPEN(item.unitPrice)}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {item.discount ? formatPEN(item.discount) : "—"}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{formatPEN(item.total)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <h3 className="mb-1 font-medium text-sm">Pagos</h3>
                <ul className="grid gap-1 text-sm">
                  {note.payments.map((p) => (
                    <li key={p.id} className="grid gap-1.5">
                      <div className="flex justify-between gap-2">
                        <span>
                          {p.paymentMethodName}
                          {p.reference ? <span className="text-muted-foreground"> · Ref. {p.reference}</span> : null}
                        </span>
                        <span className="tabular-nums">{formatPEN(p.amount)}</span>
                      </div>
                      {p.voucherId ? <PaymentVoucher voucherId={p.voucherId} uploaded={p.voucherUploaded} /> : null}
                    </li>
                  ))}
                </ul>
                {note.tendered !== null ? (
                  <p className="mt-1 text-muted-foreground text-xs">Efectivo recibido {formatPEN(note.tendered)}</p>
                ) : null}
              </div>
              <dl className="grid gap-1 text-sm">
                <div className="flex justify-between">
                  <dt>Subtotal</dt>
                  <dd className="tabular-nums">{formatPEN(note.subtotal)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt>Descuentos</dt>
                  <dd className="tabular-nums">{formatPEN(note.itemsDiscount + note.discount)}</dd>
                </div>
                <div className="flex justify-between font-semibold text-base">
                  <dt>Total</dt>
                  <dd className="tabular-nums">{formatPEN(note.total)}</dd>
                </div>
              </dl>
            </div>
            {note.note ? <p className="text-muted-foreground text-sm">Nota: {note.note}</p> : null}

            {voiding ? (
              <div className="grid gap-2 rounded-lg border p-3">
                <Field
                  label="Motivo de la anulación"
                  htmlFor="void-reason"
                  hint="Mínimo 3 caracteres. Queda registrado en la auditoría."
                >
                  <Textarea id="void-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={2} />
                </Field>
                <div className="flex justify-end gap-2">
                  <Button variant="outline" onClick={() => setVoiding(false)} disabled={voidNote.isPending}>
                    Cancelar
                  </Button>
                  <Button
                    variant="destructive"
                    disabled={reason.trim().length < 3 || voidNote.isPending}
                    onClick={() => voidNote.mutate()}
                  >
                    {voidNote.isPending ? <Spinner /> : null}
                    Confirmar anulación
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        <DialogFooter>
          <Button variant="outline" onClick={close}>
            Cerrar
          </Button>
          {note && note.status === "issued" && !voiding ? (
            <Button variant="destructive" onClick={() => setVoiding(true)}>
              Anular nota
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Photo of the payment proof taken at the register; it may still be on its way from an offline register. */
export function PaymentVoucher({ voucherId, uploaded }: { voucherId: string; uploaded: boolean }) {
  if (!uploaded) {
    return <p className="text-muted-foreground text-xs">Comprobante pendiente: la caja lo enviará al sincronizar.</p>;
  }
  const src = `/api/v1/admin/vouchers/${voucherId}/file`;
  return (
    <a
      href={src}
      target="_blank"
      rel="noreferrer"
      className="flex w-fit items-center gap-2 rounded-md border p-1 pr-3 text-primary text-xs hover:bg-muted/60"
    >
      {/* biome-ignore lint/performance/noImgElement: private photo served by the API with the admin session. */}
      <img src={src} alt="" className="size-12 rounded object-cover" />
      Ver comprobante
    </a>
  );
}
