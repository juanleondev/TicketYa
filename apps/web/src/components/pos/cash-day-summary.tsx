import { formatPEN } from "@ticketya/shared";
import type { CashDaySummary } from "@/lib/pos/cash";
import { cn } from "@/lib/utils";

/** Expected cash of today on this register: cash sales + ingresos − salidas. */
export function CashDaySummaryCard({ summary }: { summary: CashDaySummary }) {
  return (
    <section aria-labelledby="cash-day-title" className="grid gap-3 rounded-xl border bg-card p-4 shadow-sm">
      <h2 id="cash-day-title" className="font-semibold text-lg">
        Caja de hoy
      </h2>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 text-base">
        <dt className="text-muted-foreground">Ventas en efectivo</dt>
        <dd className="text-right tabular-nums">{formatPEN(summary.cashSales)}</dd>
        <dt className="text-muted-foreground">Ingresos</dt>
        <dd className="text-right text-success tabular-nums">+ {formatPEN(summary.cashIn)}</dd>
        <dt className="text-muted-foreground">Salidas</dt>
        <dd className="text-right tabular-nums">− {formatPEN(summary.cashOut)}</dd>
        <dt className="border-t pt-2 font-semibold">Efectivo esperado</dt>
        <dd
          className={cn(
            "border-t pt-2 text-right font-bold text-xl tabular-nums",
            summary.expected < 0 ? "text-destructive" : "text-primary",
          )}
        >
          {summary.expected < 0 && "− "}
          {formatPEN(Math.abs(summary.expected))}
        </dd>
      </dl>
      <p className="text-muted-foreground text-xs">
        Cuenta solo lo registrado en este dispositivo. El panel muestra la cifra completa de la caja.
      </p>
    </section>
  );
}
