"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type DecideErpDeliveriesRequest,
  type ErpDelivery,
  type ErpDeliveryView,
  formatLimaDateTime,
  formatPEN,
} from "@ticketya/shared";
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { adminApi, apiErrorMessage, apiErrorStatus, parseResponse } from "@/lib/api";
import { EmptyState, ErrorState, LoadingRows, PageHeader } from "./common";
import { ERP_DELIVERIES_KEY, useErpDeliverySummary } from "./queries";

const VIEWS: Record<ErpDeliveryView, { label: string; help: string; empty: string }> = {
  pending: {
    label: "Por entregar",
    help: "TicketYa las envía solo y vuelve a intentar hasta que el ERP confirme que las recibió.",
    empty: "No hay ventas por entregar",
  },
  review: {
    label: "Por decidir",
    help: "Se vendieron antes de activar el ERP y llegaron después. Envíalas solo si su mercadería todavía estaba en tu conteo inicial.",
    empty: "No hay ventas por decidir",
  },
  skipped: {
    label: "No enviadas",
    help: "Ventas que decidiste no enviar y anulaciones de ventas que el ERP no tiene. Si la mercadería de una anulación volvió después del conteo inicial, regístrala en el ERP.",
    empty: "No dejaste ninguna venta sin enviar",
  },
};

const ERRORS: Record<NonNullable<ErpDelivery["error"]>, string> = {
  queue_failed: "No se pudo enviar.",
  invalid: "No se pudo preparar para el ERP. Escríbenos para revisarla.",
  too_large: "Tiene demasiados ítems para enviarse. Escríbenos para revisarla.",
  dead_letter: "El ERP no pudo procesarla.",
};

const DATES: Record<ErpDelivery["kind"], string> = { sale: "Vendida", void: "Anulada", link: "Conciliado" };

function noteNumber({ series, number }: ErpDelivery) {
  return `${series}-${String(number).padStart(8, "0")}`;
}

function Status({ delivery, view }: { delivery: ErpDelivery; view: ErpDeliveryView }) {
  if (view === "review") return <Badge variant="outline">Falta decidir</Badge>;
  if (view === "skipped") {
    return (
      <Badge variant="secondary">{delivery.kind === "void" ? "Su venta no se envió" : "Decidiste no enviarla"}</Badge>
    );
  }
  const next = delivery.nextAttemptAt ? `Próximo intento: ${formatLimaDateTime(delivery.nextAttemptAt)}` : null;
  return (
    <>
      {delivery.error ? (
        <span className="text-destructive">{ERRORS[delivery.error]}</span>
      ) : (
        <span>{delivery.publishedAt ? "Enviada. Falta que el ERP confirme." : "Se enviará en unos minutos."}</span>
      )}
      {delivery.attempts > 0 && next ? <span className="block text-muted-foreground text-xs">{next}</span> : null}
    </>
  );
}

/** Sales, voids and links the ERP does not have yet, and why. */
export function ErpDeliveriesSection() {
  const queryClient = useQueryClient();
  const summary = useErpDeliverySummary();
  const [view, setView] = useState<ErpDeliveryView>("pending");
  const [page, setPage] = useState(1);
  const [sending, setSending] = useState<ErpDelivery[]>([]);
  // Apart, so that the dialog keeps its text while it closes.
  const [confirming, setConfirming] = useState(false);
  const enabled = summary.data?.enabled === true;

  const list = useQuery({
    queryKey: [...ERP_DELIVERIES_KEY, { view, page }],
    queryFn: () => parseResponse(adminApi.api.v1.admin["erp-deliveries"].$get({ query: { view, page: String(page) } })),
    enabled,
    refetchInterval: 30_000,
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ERP_DELIVERIES_KEY });
  const resend = useMutation({
    mutationFn: (ids: string[]) =>
      parseResponse(adminApi.api.v1.admin["erp-deliveries"].resend.$post({ json: { ids } })),
    onSuccess: () => toast.success("Se está enviando de nuevo."),
    onError: (error) => toast.error(apiErrorMessage(error, "No se pudo reenviar.")),
    onSettled: refresh,
  });
  const decide = useMutation({
    mutationFn: (input: DecideErpDeliveriesRequest) =>
      parseResponse(adminApi.api.v1.admin["erp-deliveries"].decide.$post({ json: input })),
    onSuccess: ({ changed }, { send }) => {
      const sales = changed === 1 ? "1 venta" : `${changed} ventas`;
      toast.success(send ? `Se está enviando al ERP: ${sales}.` : `No se enviará al ERP: ${sales}.`);
      setConfirming(false);
    },
    onError: (error) => {
      toast.error(apiErrorMessage(error, "No se pudo guardar tu decisión."));
      // Someone else decided first: trying again would fail too.
      if (apiErrorStatus(error) === 409) setConfirming(false);
    },
    onSettled: refresh,
  });
  const confirmSend = (sales: ErpDelivery[]) => {
    setSending(sales);
    setConfirming(true);
  };
  const busy = resend.isPending || decide.isPending;

  const rows = list.data?.deliveries ?? [];
  const totalPages = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.pageSize)) : 1;
  // The last row of the last page may have just left the list.
  if (list.data && page > totalPages) setPage(totalPages);

  const header = (
    <PageHeader title="Envíos al ERP" description="Ventas y anulaciones que el ERP todavía no tiene, y por qué." />
  );
  if (!enabled) {
    return (
      <>
        {header}
        {summary.isPending ? <LoadingRows /> : null}
        {summary.isError ? <ErrorState error={summary.error} onRetry={() => summary.refetch()} /> : null}
        {summary.data ? <EmptyState title="Este negocio no tiene el ERP" /> : null}
      </>
    );
  }

  return (
    <>
      {header}
      <Tabs
        value={view}
        onValueChange={(value) => {
          setView(value as ErpDeliveryView);
          setPage(1);
        }}
      >
        <TabsList>
          {Object.entries(VIEWS).map(([value, { label }]) => {
            const total = value === "skipped" ? 0 : (summary.data?.[value as "pending" | "review"] ?? 0);
            return (
              <TabsTrigger key={value} value={value}>
                {label}
                {total > 0 ? ` (${total})` : null}
              </TabsTrigger>
            );
          })}
        </TabsList>
      </Tabs>
      <div className="my-4 flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-muted-foreground text-sm">{VIEWS[view].help}</p>
        {view === "review" && rows.length > 1 ? (
          <div className="flex gap-2">
            <Button size="sm" variant="outline" disabled={busy} onClick={() => confirmSend(rows)}>
              Enviar las {rows.length}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => decide.mutate({ ids: rows.map((row) => row.id), send: false, from: "review" })}
            >
              No enviar las {rows.length}
            </Button>
          </div>
        ) : null}
      </div>

      {list.isPending ? <LoadingRows /> : null}
      {list.isError ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : null}
      {list.data && rows.length === 0 ? <EmptyState title={VIEWS[view].empty} /> : null}
      {rows.length > 0 ? (
        <>
          <div className="overflow-x-auto rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Nota</TableHead>
                  <TableHead>Tienda</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead>Estado</TableHead>
                  <TableHead className="sr-only">Acciones</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell>
                      <span className="font-mono text-xs">{noteNumber(row)}</span>
                      {row.kind === "void" ? (
                        <Badge variant="destructive" className="ml-1">
                          Anulación
                        </Badge>
                      ) : row.kind === "link" ? (
                        <Badge variant="secondary" className="ml-1">
                          Ítem conciliado
                        </Badge>
                      ) : row.saleNoteStatus === "voided" ? (
                        <Badge variant="outline" className="ml-1">
                          Anulada
                        </Badge>
                      ) : null}
                      <span className="block text-muted-foreground text-xs">
                        {DATES[row.kind]}: {formatLimaDateTime(row.kind === "sale" ? row.issuedAt : row.createdAt)}
                      </span>
                      {view === "review" ? (
                        <span className="block text-muted-foreground text-xs">
                          Recibida: {formatLimaDateTime(row.receivedAt)}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="whitespace-normal">{row.storeName}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatPEN(row.total)}</TableCell>
                    <TableCell className="whitespace-normal">
                      <Status delivery={row} view={view} />
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-2">
                        {view === "pending" ? (
                          <Button size="sm" variant="outline" disabled={busy} onClick={() => resend.mutate([row.id])}>
                            Reenviar
                          </Button>
                        ) : null}
                        {row.canSend ? (
                          <Button size="sm" variant="outline" disabled={busy} onClick={() => confirmSend([row])}>
                            Enviar
                          </Button>
                        ) : null}
                        {view === "review" ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            onClick={() => decide.mutate({ ids: [row.id], send: false, from: "review" })}
                          >
                            No enviar
                          </Button>
                        ) : null}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {totalPages > 1 ? (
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
          ) : null}
        </>
      ) : null}

      <Dialog open={confirming} onOpenChange={(open) => (open || busy ? undefined : setConfirming(false))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {sending.length === 1 && sending[0]
                ? `Enviar la nota ${noteNumber(sending[0])}`
                : `Enviar ${sending.length} ventas`}
            </DialogTitle>
            <DialogDescription>
              El ERP descontará su mercadería de tu stock. Si ya no estaba en tu conteo inicial, se descontará dos
              veces. No se puede deshacer.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setConfirming(false)}>
              Cancelar
            </Button>
            <Button
              disabled={busy}
              onClick={() =>
                decide.mutate({
                  ids: sending.map((sale) => sale.id),
                  send: true,
                  from: view === "skipped" ? "skipped" : "review",
                })
              }
            >
              Enviar al ERP
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
