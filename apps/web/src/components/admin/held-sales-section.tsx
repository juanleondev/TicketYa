"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  formatLimaDateTime,
  formatPEN,
  formatSaleNoteNumber,
  type HeldSaleNote,
  type HeldSaleNoteState,
  type SaleNoteDetail,
} from "@ticketya/shared";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { adminApi, apiErrorMessage, parseResponse } from "@/lib/api";
import { EmptyState, ErrorState, Field, LoadingRows, PageHeader, Spinner } from "./common";
import { CASH_SUMMARY_KEY, HELD_SALES_KEY } from "./queries";
import { DOC_LABEL, PaymentVoucher } from "./sale-notes-section";

const EMPTY: Record<HeldSaleNoteState, string> = {
  pending: "No hay ventas por revisar",
  recorded: "No hay ventas registradas desde aquí",
  discarded: "No hay ventas descartadas",
};

/** Sales whose number another one already has. They count nowhere until someone records them here. */
export function HeldSalesSection() {
  const [state, setState] = useState<HeldSaleNoteState>("pending");
  const [page, setPage] = useState(1);
  const [reviewing, setReviewing] = useState<HeldSaleNote | null>(null);

  const sales = useQuery({
    queryKey: [...HELD_SALES_KEY, { state, page }],
    queryFn: () =>
      parseResponse(adminApi.api.v1.admin["held-sale-notes"].$get({ query: { state, page: String(page) } })),
  });
  const totalPages = sales.data ? Math.max(1, Math.ceil(sales.data.total / sales.data.pageSize)) : 1;
  // The last sale of the last page may have just left the list.
  if (sales.data && page > totalPages) setPage(totalPages);

  return (
    <>
      <PageHeader
        title="Ventas por revisar"
        description="Ventas que llegaron con un número que ya tiene otra venta, porque su caja se activó en dos equipos. No suman en los totales, la caja ni el stock hasta que las registres."
      />
      <div className="mb-4 max-w-56">
        <Field label="Estado" htmlFor="h-state">
          <NativeSelect
            id="h-state"
            className="w-full"
            value={state}
            onChange={(e) => {
              setState(e.target.value as HeldSaleNoteState);
              setPage(1);
            }}
          >
            <NativeSelectOption value="pending">Por revisar</NativeSelectOption>
            <NativeSelectOption value="recorded">Registradas</NativeSelectOption>
            <NativeSelectOption value="discarded">Descartadas</NativeSelectOption>
          </NativeSelect>
        </Field>
      </div>

      {sales.isPending ? <LoadingRows /> : null}
      {sales.isError ? <ErrorState error={sales.error} onRetry={() => sales.refetch()} /> : null}
      {sales.data?.saleNotes.length === 0 ? <EmptyState title={EMPTY[state]} /> : null}
      {sales.data && sales.data.saleNotes.length > 0 ? (
        <>
          <ul className="grid gap-3" aria-label="Ventas">
            {sales.data.saleNotes.map((sale) => (
              <li key={sale.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4">
                <div className="min-w-0 space-y-1">
                  <p>
                    <span className="font-medium font-mono">{formatSaleNoteNumber(sale.series, sale.number)}</span>
                    {" · "}
                    <span className="font-semibold tabular-nums">{formatPEN(sale.total)}</span>
                  </p>
                  <p className="text-muted-foreground text-sm">
                    {[formatLimaDateTime(sale.issuedAt), sale.storeName, sale.registerName, sale.sellerName].join(
                      " · ",
                    )}
                  </p>
                  <Outcome sale={sale} />
                </div>
                {sale.state === "recorded" ? null : (
                  <Button variant="outline" onClick={() => setReviewing(sale)}>
                    Revisar
                  </Button>
                )}
              </li>
            ))}
          </ul>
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

      {reviewing ? <ReviewDialog sale={reviewing} onClose={() => setReviewing(null)} /> : null}
    </>
  );
}

function Outcome({ sale }: { sale: HeldSaleNote }) {
  if (sale.state === "pending") return null;
  const when = `${sale.resolvedAt ? ` el ${formatLimaDateTime(sale.resolvedAt)}` : ""}${
    sale.resolvedByName ? ` por ${sale.resolvedByName}` : ""
  }`;
  return (
    <p className="text-sm">
      {sale.state === "recorded"
        ? `Registrada${sale.recordedAs ? ` como ${formatSaleNoteNumber(sale.recordedAs.series, sale.recordedAs.number)}` : ""}${when}.`
        : `Descartada${when}. Motivo: ${sale.discardReason}`}
    </p>
  );
}

function ReviewDialog({ sale, onClose }: { sale: HeldSaleNote; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [discarding, setDiscarding] = useState(false);
  const [reason, setReason] = useState("");
  const { id, sameNumberId } = sale;
  const number = formatSaleNoteNumber(sale.series, sale.number);

  const other = useQuery({
    queryKey: ["admin", "sale-note", sameNumberId],
    queryFn: () =>
      parseResponse(adminApi.api.v1.admin["sale-notes"][":id"].$get({ param: { id: sameNumberId ?? "" } })),
    enabled: sameNumberId !== null,
  });

  const settle = () => {
    for (const queryKey of [HELD_SALES_KEY, ["admin", "sale-notes"], ["admin", "unlisted-items"], CASH_SUMMARY_KEY]) {
      queryClient.invalidateQueries({ queryKey });
    }
  };
  const record = useMutation({
    mutationFn: () => parseResponse(adminApi.api.v1.admin["held-sale-notes"][":id"].record.$post({ param: { id } })),
    onSuccess: ({ saleNote }) => {
      toast.success(`Venta registrada con el número ${formatSaleNoteNumber(saleNote.series, saleNote.number)}.`);
      onClose();
    },
    onError: (error) => toast.error(apiErrorMessage(error, "No se pudo registrar la venta.")),
    onSettled: settle,
  });
  const discard = useMutation({
    mutationFn: () =>
      parseResponse(
        adminApi.api.v1.admin["held-sale-notes"][":id"].discard.$post({
          param: { id },
          json: { reason: reason.trim() },
        }),
      ),
    onSuccess: () => {
      toast.success("Venta descartada. Sigue guardada en Descartadas.");
      onClose();
    },
    onError: (error) => toast.error(apiErrorMessage(error, "No se pudo descartar la venta.")),
    onSettled: settle,
  });
  const busy = record.isPending || discard.isPending;

  return (
    <Dialog open onOpenChange={(open) => (open || busy ? undefined : onClose())}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Dos ventas con el número {number}</DialogTitle>
          <DialogDescription>
            Compáralas. Si son ventas distintas, registra la que está por revisar: tendrá un número nuevo y su fecha
            original. Si alguien escribió la misma venta dos veces, descártala.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 sm:grid-cols-2">
          <SaleCard title={sale.state === "discarded" ? "Descartada" : "Por revisar"} sale={sale} />
          {other.isPending && sameNumberId ? <LoadingRows rows={3} /> : null}
          {other.isError ? <ErrorState error={other.error} onRetry={() => other.refetch()} /> : null}
          {other.data ? (
            <SaleCard
              title={other.data.saleNote.status === "voided" ? "Ya registrada (anulada)" : "Ya registrada"}
              sale={other.data.saleNote}
            />
          ) : null}
        </div>

        {discarding ? (
          <Field
            label="¿Por qué se descarta?"
            htmlFor="discard-reason"
            hint="Mínimo 3 caracteres. La venta no se borra."
          >
            <Textarea
              id="discard-reason"
              maxLength={300}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={2}
            />
          </Field>
        ) : null}

        <DialogFooter>
          {discarding ? (
            <>
              <Button variant="outline" disabled={busy} onClick={() => setDiscarding(false)}>
                Volver
              </Button>
              <Button
                variant="destructive"
                disabled={busy || reason.trim().length < 3}
                onClick={() => discard.mutate()}
              >
                {discard.isPending ? <Spinner /> : null}
                Confirmar descarte
              </Button>
            </>
          ) : (
            <>
              {sale.state === "pending" ? (
                <Button variant="outline" disabled={busy} onClick={() => setDiscarding(true)}>
                  Es la misma venta, descartar
                </Button>
              ) : null}
              <Button disabled={busy} onClick={() => record.mutate()}>
                {record.isPending ? <Spinner /> : null}
                Es otra venta, registrar
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SaleCard({ title, sale }: { title: string; sale: HeldSaleNote | SaleNoteDetail }) {
  const document = sale.customerDocType && sale.customerDocNumber;
  const lines = sale.items.map((item) => ({
    id: item.id,
    label: `${item.quantity} × ${item.description}`,
    total: item.total,
  }));
  if (sale.discount > 0) lines.push({ id: "discount", label: "Descuento", total: -sale.discount });
  return (
    <section aria-label={title} className="grid content-start gap-3 rounded-lg border p-3 text-sm">
      <div>
        <h3 className="font-semibold">{title}</h3>
        <p className="text-muted-foreground">
          {formatLimaDateTime(sale.issuedAt)} · {sale.sellerName}
        </p>
        {sale.customerName || document ? (
          <p>
            Cliente: {sale.customerName}{" "}
            {sale.customerDocType && document ? `(${DOC_LABEL[sale.customerDocType]} ${sale.customerDocNumber})` : ""}
          </p>
        ) : null}
        {sale.requestedDocument ? <p>{sale.requestedDocument === "factura" ? "Factura" : "Boleta"} pedida</p> : null}
      </div>
      <ul className="grid gap-1">
        {lines.map((line) => (
          <li key={line.id} className="flex justify-between gap-2">
            <span className="min-w-0">{line.label}</span>
            <span className="tabular-nums">{formatPEN(line.total)}</span>
          </li>
        ))}
      </ul>
      <p className="flex justify-between border-t pt-2 font-semibold">
        <span>Total</span>
        <span className="tabular-nums">{formatPEN(sale.total)}</span>
      </p>
      <ul className="grid gap-1.5" aria-label="Pagos">
        {sale.payments.map((payment) => (
          <li key={payment.id} className="grid gap-1.5">
            <div className="flex justify-between gap-2">
              <span>
                {payment.paymentMethodName}
                {payment.reference ? ` · Ref. ${payment.reference}` : ""}
              </span>
              <span className="tabular-nums">{formatPEN(payment.amount)}</span>
            </div>
            {payment.voucherId ? (
              <PaymentVoucher voucherId={payment.voucherId} uploaded={payment.voucherUploaded} />
            ) : null}
          </li>
        ))}
      </ul>
      {sale.note ? <p className="text-muted-foreground">Nota: {sale.note}</p> : null}
    </section>
  );
}
