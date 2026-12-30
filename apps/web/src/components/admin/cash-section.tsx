"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  CASH_MOVEMENT_DIRECTION_LABELS,
  CASH_MOVEMENT_REASON_LABELS,
  CASH_MOVEMENT_REASONS,
  type CashMovement,
  type CashMovementDirection,
  type CashMovementReason,
  type CashMovementStatus,
  type CashSummaryRow,
  cashMovementReasonSchema,
  formatLimaDateTime,
  formatPEN,
} from "@ticketya/shared";
import { useEffect, useState } from "react";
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
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { adminApi, apiErrorMessage, parseResponse } from "@/lib/api";
import { cn } from "@/lib/utils";
import { EmptyState, ErrorState, Field, LoadingRows, limaToday, PageHeader, Spinner } from "./common";
import {
  CASH_MOVEMENTS_KEY,
  CASH_SUMMARY_KEY,
  type CashMovementFilters,
  useCashMovements,
  useCashSummary,
  useRegisters,
  useSellers,
} from "./queries";
import { StoreFilter, StoresError, useStoreOptions } from "./store-filter";

/** `YYYY-MM-DD` Lima day as `dd/mm/yyyy`. */
function formatLimaDay(day: string): string {
  const [y, m, d] = day.split("-");
  return `${d}/${m}/${y}`;
}

/** Signed amount for expected cash, which is negative when more went out than came in. */
function formatSignedPEN(cents: number): string {
  return `${cents < 0 ? "− " : ""}${formatPEN(Math.abs(cents))}`;
}

function StatusBadge({ movement }: { movement: CashMovement }) {
  if (movement.status === "voided") return <Badge variant="destructive">Anulado</Badge>;
  if (movement.outstanding === null) return <Badge variant="secondary">Activo</Badge>;
  return movement.outstanding > 0 ? (
    <Badge className="bg-warning/15 text-warning tabular-nums">Por cobrar {formatPEN(movement.outstanding)}</Badge>
  ) : (
    <Badge className="bg-success/10 text-success">Devuelto</Badge>
  );
}

export function CashSection() {
  const [from, setFrom] = useState(() => limaToday(-6));
  const [to, setTo] = useState(() => limaToday());
  const [storeId, setStoreId] = useState("");
  const [registerId, setRegisterId] = useState("");
  const [userId, setUserId] = useState("");
  const [direction, setDirection] = useState<"" | CashMovementDirection>("");
  const [reason, setReason] = useState<"" | CashMovementReason>("");
  const [status, setStatus] = useState<"" | CashMovementStatus>("");
  const [openLoans, setOpenLoans] = useState(false);
  const [page, setPage] = useState(1);
  // Kept as a snapshot so a refetch that drops the row (e.g. with filters) does not close the dialog.
  const [voiding, setVoiding] = useState<CashMovement | null>(null);
  const registers = useRegisters();
  const sellers = useSellers();
  const stores = useStoreOptions();
  const manyStores = stores.length > 0;
  const registerOptions = registers.data?.registers.filter((r) => !storeId || r.storeId === storeId);

  const rangeInvalid = Boolean(from && to && from > to);
  // The summary needs both days; the list also works with an open range.
  const summaryEnabled = Boolean(from && to) && !rangeInvalid;
  const summary = useCashSummary({ from, to, storeId, registerId }, summaryEnabled);
  // "Solo préstamos abiertos" already fixes the type, reason and status, and ignores the
  // dates: a loan from last month that is still owed must not look paid back.
  const filters: CashMovementFilters = {
    from: openLoans ? "" : from,
    to: openLoans ? "" : to,
    storeId,
    registerId,
    userId,
    direction: openLoans ? "" : direction,
    reason: openLoans ? "" : reason,
    status: openLoans ? "" : status,
    openLoans,
    page,
  };
  const listEnabled = openLoans || !rangeInvalid;
  const movements = useCashMovements(filters, listEnabled);

  const resetPage =
    <T,>(setter: (value: T) => void) =>
    (value: T) => {
      setter(value);
      setPage(1);
    };
  const reasonOptions = direction ? CASH_MOVEMENT_REASONS[direction] : cashMovementReasonSchema.options;
  const totalPages = movements.data ? Math.max(1, Math.ceil(movements.data.total / movements.data.pageSize)) : 1;
  // Voiding with the "Activos" filter can empty the last page: go back to the new last one.
  const lastPage = movements.data && !movements.isPlaceholderData ? totalPages : null;
  useEffect(() => {
    if (lastPage !== null && page > lastPage) setPage(lastPage);
  }, [page, lastPage]);

  return (
    <>
      <PageHeader
        title="Movimientos de caja"
        description="Ingresos y salidas de efectivo registrados en tus cajas, fuera de las ventas. Las fechas son días en hora de Lima."
      />

      <form
        className={cn("mb-4 grid gap-3", manyStores ? "sm:grid-cols-2 lg:grid-cols-4" : "sm:grid-cols-3")}
        onSubmit={(e) => e.preventDefault()}
      >
        <Field label="Desde" htmlFor="c-from">
          <Input
            id="c-from"
            type="date"
            value={from}
            max={to || undefined}
            onChange={(e) => resetPage(setFrom)(e.target.value)}
          />
        </Field>
        <Field label="Hasta" htmlFor="c-to">
          <Input
            id="c-to"
            type="date"
            value={to}
            min={from || undefined}
            onChange={(e) => resetPage(setTo)(e.target.value)}
          />
        </Field>
        {manyStores ? (
          <StoreFilter
            id="c-store"
            stores={stores}
            value={storeId}
            onChange={(next) => {
              resetPage(setStoreId)(next);
              // Keep the register only if it belongs to the new store.
              const current = registers.data?.registers.find((r) => r.id === registerId);
              if (next && current?.storeId !== next) setRegisterId("");
            }}
          />
        ) : null}
        <Field label="Caja" htmlFor="c-register">
          <NativeSelect
            id="c-register"
            className="w-full"
            value={registerId}
            onChange={(e) => resetPage(setRegisterId)(e.target.value)}
          >
            <NativeSelectOption value="">Todas</NativeSelectOption>
            {registerOptions?.map((r) => (
              <NativeSelectOption key={r.id} value={r.id}>
                {manyStores && !storeId ? `${r.storeName} · ` : ""}
                {r.name} · {r.series}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
      </form>

      <StoresError />
      {rangeInvalid ? (
        <p role="alert" className="mb-4 text-destructive text-sm">
          La fecha inicial no puede ser posterior a la final.
        </p>
      ) : null}

      <section aria-labelledby="cash-summary-title" className="mb-8">
        <h2 id="cash-summary-title" className="font-semibold text-lg">
          Efectivo esperado por día
        </h2>
        <p className="mb-3 text-muted-foreground text-sm">
          Ventas en efectivo + ingresos − salidas de cada caja. Los movimientos anulados no cuentan.
        </p>
        {!from || !to ? (
          <p className="text-muted-foreground text-sm">Elige las dos fechas para ver el resumen.</p>
        ) : null}
        {summary.isPending && summaryEnabled ? <LoadingRows rows={2} /> : null}
        {summary.isError && summaryEnabled ? (
          <ErrorState error={summary.error} onRetry={() => summary.refetch()} />
        ) : null}
        {/* Without valid dates the previous range is still kept as placeholder data: hide it. */}
        {summaryEnabled && summary.data && summary.data.rows.length === 0 ? (
          <EmptyState
            title="Sin efectivo en estas fechas"
            description="No hay ventas en efectivo ni movimientos de caja en el rango elegido."
          />
        ) : null}
        {summaryEnabled && summary.data && summary.data.rows.length > 0 ? (
          <SummaryTable
            rows={summary.data.rows}
            manyStores={manyStores}
            showAll={!storeId}
            // The rows of one register are not the total of its store.
            showTotals={manyStores && !registerId}
            stale={summary.isPlaceholderData}
          />
        ) : null}
      </section>

      <section aria-labelledby="cash-moves-title">
        <h2 id="cash-moves-title" className="mb-3 font-semibold text-lg">
          Movimientos
        </h2>
        <form className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5" onSubmit={(e) => e.preventDefault()}>
          <Field label="Tipo" htmlFor="c-direction">
            <NativeSelect
              id="c-direction"
              className="w-full"
              value={openLoans ? "" : direction}
              disabled={openLoans}
              onChange={(e) => {
                const next = e.target.value as "" | CashMovementDirection;
                resetPage(setDirection)(next);
                // Keep the reason only if it belongs to the new type.
                if (next && reason && !CASH_MOVEMENT_REASONS[next].includes(reason)) setReason("");
              }}
            >
              <NativeSelectOption value="">Todos</NativeSelectOption>
              <NativeSelectOption value="in">Ingresos</NativeSelectOption>
              <NativeSelectOption value="out">Salidas</NativeSelectOption>
            </NativeSelect>
          </Field>
          <Field label="Motivo" htmlFor="c-reason">
            <NativeSelect
              id="c-reason"
              className="w-full"
              value={openLoans ? "" : reason}
              disabled={openLoans}
              onChange={(e) => resetPage(setReason)(e.target.value as "" | CashMovementReason)}
            >
              <NativeSelectOption value="">Todos</NativeSelectOption>
              {reasonOptions.map((r) => (
                <NativeSelectOption key={r} value={r}>
                  {CASH_MOVEMENT_REASON_LABELS[r]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field label="Vendedor" htmlFor="c-seller">
            <NativeSelect
              id="c-seller"
              className="w-full"
              value={userId}
              onChange={(e) => resetPage(setUserId)(e.target.value)}
            >
              <NativeSelectOption value="">Todos</NativeSelectOption>
              {sellers.data?.sellers.map((s) => (
                <NativeSelectOption key={s.id} value={s.id}>
                  {s.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field label="Estado" htmlFor="c-status">
            <NativeSelect
              id="c-status"
              className="w-full"
              value={openLoans ? "" : status}
              disabled={openLoans}
              onChange={(e) => resetPage(setStatus)(e.target.value as "" | CashMovementStatus)}
            >
              <NativeSelectOption value="">Todos</NativeSelectOption>
              <NativeSelectOption value="active">Activos</NativeSelectOption>
              <NativeSelectOption value="voided">Anulados</NativeSelectOption>
            </NativeSelect>
          </Field>
          <label className="flex min-h-11 items-center gap-2 self-end text-sm">
            <input
              type="checkbox"
              className="size-4"
              checked={openLoans}
              onChange={(e) => resetPage(setOpenLoans)(e.target.checked)}
            />
            Solo préstamos abiertos
          </label>
        </form>
        {openLoans ? (
          <p className="-mt-2 mb-4 text-muted-foreground text-sm">
            Todos los préstamos que aún te deben, de cualquier fecha.
          </p>
        ) : null}

        {movements.isPending && listEnabled ? <LoadingRows /> : null}
        {movements.isError ? <ErrorState error={movements.error} onRetry={() => movements.refetch()} /> : null}
        {movements.data && movements.data.cashMovements.length === 0 ? (
          <EmptyState
            title={openLoans ? "No hay préstamos abiertos" : "No hay movimientos de caja"}
            description={
              openLoans
                ? "No hay préstamos por cobrar con los filtros elegidos."
                : "Prueba con otro rango de fechas o quita algún filtro."
            }
          />
        ) : null}
        {movements.data && movements.data.cashMovements.length > 0 ? (
          <>
            <div className="overflow-x-auto rounded-xl border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Fecha</TableHead>
                    {manyStores ? <TableHead>Tienda</TableHead> : null}
                    <TableHead>Caja</TableHead>
                    <TableHead>Vendedor</TableHead>
                    <TableHead>Motivo</TableHead>
                    <TableHead>Persona</TableHead>
                    <TableHead className="text-right">Monto</TableHead>
                    <TableHead>Estado</TableHead>
                    <TableHead className="sr-only">Acciones</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {movements.data.cashMovements.map((movement) => (
                    <TableRow key={movement.id}>
                      <TableCell>{formatLimaDateTime(movement.occurredAt)}</TableCell>
                      {manyStores ? <TableCell>{movement.storeName}</TableCell> : null}
                      <TableCell>{movement.registerName}</TableCell>
                      <TableCell>{movement.userName}</TableCell>
                      <TableCell className="whitespace-normal">
                        <span className="block">{CASH_MOVEMENT_REASON_LABELS[movement.reason]}</span>
                        {movement.note ? (
                          <span className="block text-muted-foreground text-xs">{movement.note}</span>
                        ) : null}
                      </TableCell>
                      <TableCell>{movement.counterparty ?? "—"}</TableCell>
                      <TableCell
                        className={cn(
                          "text-right tabular-nums",
                          movement.status === "voided" && "text-muted-foreground line-through",
                        )}
                      >
                        <span className="sr-only">{CASH_MOVEMENT_DIRECTION_LABELS[movement.direction]} </span>
                        {movement.direction === "in" ? "+ " : "− "}
                        {formatPEN(movement.amount)}
                      </TableCell>
                      <TableCell className="whitespace-normal">
                        <StatusBadge movement={movement} />
                        {movement.status === "voided" ? (
                          <span className="mt-1 block max-w-56 text-muted-foreground text-xs">
                            {movement.voidedByName ? `Por ${movement.voidedByName}. ` : ""}Motivo: {movement.voidReason}
                          </span>
                        ) : null}
                      </TableCell>
                      <TableCell>
                        {movement.status === "active" ? (
                          <Button variant="outline" size="sm" onClick={() => setVoiding(movement)}>
                            Anular
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <div className="mt-3 flex items-center justify-between gap-2 text-sm">
              <span className="text-muted-foreground">
                {movements.data.total} {movements.data.total === 1 ? "movimiento" : "movimientos"}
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
      </section>

      <VoidMovementDialog movement={voiding} showStore={manyStores} onClose={() => setVoiding(null)} />
    </>
  );
}

type CashTotal = Pick<
  CashSummaryRow,
  "cashSales" | "cashIn" | "cashOut" | "expected" | "openLoansCount" | "openLoansAmount"
>;

function sumRows(rows: CashSummaryRow[]): CashTotal {
  const total = { cashSales: 0, cashIn: 0, cashOut: 0, expected: 0, openLoansCount: 0, openLoansAmount: 0 };
  for (const row of rows) {
    for (const key of Object.keys(total) as (keyof CashTotal)[]) total[key] += row[key];
  }
  return total;
}

/** Totals of the range per store, by name, and of every store when none is chosen. */
function cashTotals(rows: CashSummaryRow[], showAll: boolean): { key: string; label: string; total: CashTotal }[] {
  const byStore = new Map<string, CashSummaryRow[]>();
  for (const row of rows) byStore.set(row.storeId, [...(byStore.get(row.storeId) ?? []), row]);
  const totals = [...byStore].map(([key, storeRows]) => ({
    key,
    label: storeRows[0]?.storeName ?? "",
    total: sumRows(storeRows),
  }));
  totals.sort((a, b) => a.label.localeCompare(b.label, "es"));
  return showAll ? [...totals, { key: "all", label: "Todas las tiendas", total: sumRows(rows) }] : totals;
}

function AmountCells({ row }: { row: CashTotal }) {
  return (
    <>
      <TableCell className="text-right tabular-nums">{formatPEN(row.cashSales)}</TableCell>
      <TableCell className="text-right text-success tabular-nums">+ {formatPEN(row.cashIn)}</TableCell>
      <TableCell className="text-right tabular-nums">− {formatPEN(row.cashOut)}</TableCell>
      <TableCell
        className={cn("text-right font-semibold tabular-nums", row.expected < 0 ? "text-destructive" : "text-primary")}
      >
        {formatSignedPEN(row.expected)}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {row.openLoansCount > 0 ? `${row.openLoansCount} · ${formatPEN(row.openLoansAmount)}` : "Ninguno"}
      </TableCell>
    </>
  );
}

function SummaryTable({
  rows,
  manyStores,
  showAll,
  showTotals,
  stale,
}: {
  rows: CashSummaryRow[];
  manyStores: boolean;
  showAll: boolean;
  showTotals: boolean;
  /** The rows are still those of the previous filters. */
  stale: boolean;
}) {
  return (
    <div className="overflow-x-auto rounded-xl border">
      <Table>
        <TableHeader>
          <TableRow>
            {manyStores ? <TableHead>Tienda</TableHead> : null}
            <TableHead>Caja</TableHead>
            <TableHead>Fecha</TableHead>
            <TableHead className="text-right">Ventas efectivo</TableHead>
            <TableHead className="text-right">Ingresos</TableHead>
            <TableHead className="text-right">Salidas</TableHead>
            <TableHead className="text-right">Efectivo esperado</TableHead>
            <TableHead className="text-right">Préstamos abiertos</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={`${row.registerId}|${row.date}`}>
              {manyStores ? <TableCell>{row.storeName}</TableCell> : null}
              <TableCell>
                {row.registerName} · {row.series}
              </TableCell>
              <TableCell className="tabular-nums">{formatLimaDay(row.date)}</TableCell>
              <AmountCells row={row} />
            </TableRow>
          ))}
        </TableBody>
        {showTotals ? (
          // Hidden in place until the rows match the filters, so no total gets a wrong label.
          <TableFooter className={cn(stale && "invisible")}>
            {cashTotals(rows, showAll).map(({ key, label, total }) => (
              <TableRow key={key}>
                <TableCell colSpan={3}>{key === "all" ? label : `Total ${label}`}</TableCell>
                <AmountCells row={total} />
              </TableRow>
            ))}
          </TableFooter>
        ) : null}
      </Table>
    </div>
  );
}

/** e.g. "Salida de S/ 20.00 · Préstamo · Pedro · Caja 1, 03/12/2026 10:15". */
function describeMovement(movement: CashMovement, showStore: boolean): string {
  const parts = [
    `${CASH_MOVEMENT_DIRECTION_LABELS[movement.direction]} de ${formatPEN(movement.amount)}`,
    CASH_MOVEMENT_REASON_LABELS[movement.reason],
    movement.counterparty,
    showStore && movement.storeName,
    `${movement.registerName}, ${formatLimaDateTime(movement.occurredAt)}`,
  ];
  return parts.filter(Boolean).join(" · ");
}

function VoidMovementDialog({
  movement,
  showStore,
  onClose,
}: {
  movement: CashMovement | null;
  showStore: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");

  const voidMovement = useMutation({
    mutationFn: (id: string) =>
      parseResponse(
        adminApi.api.v1.admin["cash-movements"][":id"].void.$post({
          param: { id },
          json: { reason: reason.trim() },
        }),
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: CASH_MOVEMENTS_KEY });
      queryClient.invalidateQueries({ queryKey: CASH_SUMMARY_KEY });
      toast.success("Movimiento anulado.");
      close();
    },
    // A 409 may mean another admin already voided it: refresh the list behind the dialog.
    onError: () => queryClient.invalidateQueries({ queryKey: CASH_MOVEMENTS_KEY }),
  });

  function close() {
    setReason("");
    voidMovement.reset();
    onClose();
  }

  return (
    <Dialog
      open={movement !== null}
      // Stay open while voiding, so an error is not lost behind a closed dialog.
      onOpenChange={(open) => (open || voidMovement.isPending ? undefined : close())}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Anular movimiento</DialogTitle>
          <DialogDescription>{movement ? describeMovement(movement, showStore) : ""}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (movement && reason.trim().length >= 3) voidMovement.mutate(movement.id);
          }}
        >
          <p className="text-muted-foreground text-sm">Deja de contar en el efectivo esperado. No se puede deshacer.</p>
          <Field
            label="Motivo de la anulación"
            htmlFor="cash-void-reason"
            hint="Mínimo 3 caracteres. Queda registrado en la auditoría."
          >
            <Textarea
              id="cash-void-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={2}
              maxLength={500}
            />
          </Field>
          {voidMovement.isError ? (
            <p role="alert" className="rounded-lg bg-destructive/10 p-2 text-destructive text-sm">
              {apiErrorMessage(voidMovement.error, "No se pudo anular el movimiento.")}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close} disabled={voidMovement.isPending}>
              Cancelar
            </Button>
            <Button type="submit" variant="destructive" disabled={reason.trim().length < 3 || voidMovement.isPending}>
              {voidMovement.isPending ? <Spinner /> : null}
              Confirmar anulación
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
