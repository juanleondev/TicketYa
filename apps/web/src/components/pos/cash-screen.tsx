"use client";

import {
  CASH_MOVEMENT_REASON_LABELS,
  type CashMovementInput,
  cashMovementInputSchema,
  formatLimaDateTime,
  formatPEN,
  limaDayRange,
  newId,
  type PosBootstrapResponse,
  toLimaDateString,
} from "@ticketya/shared";
import { useLiveQuery } from "dexie-react-hooks";
import { CircleAlert, CircleCheck, Clock, HandCoins, LoaderCircle, Plus, Printer, Wallet } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { type LocalCashMovement, type LocalSeller, localDb } from "@/lib/local-db";
import {
  type CashMovementForm,
  type CashMovementFormCheck,
  type OpenLoanView,
  openLoansView,
  recordCashMovement,
  summarizeCashDay,
} from "@/lib/pos/cash";
import { useBootstrap, useBootstrapAt, useCashMovements, useDeactivated, usePaymentMethods } from "@/lib/pos/hooks";
import { runSync } from "@/lib/pos/sync-engine";
import { cn } from "@/lib/utils";
import { CashDaySummaryCard } from "./cash-day-summary";
import { CashMovementDialog, emptyCashMovementForm, repaymentForm } from "./cash-movement-dialog";
import { OtherRegisterNotice } from "./other-register-notice";
import { PinLock } from "./pin-lock";
import { usePosSession } from "./pos-context";
import { usePrintCashMovement } from "./print-provider";
import { ResendButton } from "./resend-button";

type Bootstrap = Omit<PosBootstrapResponse, "sellers" | "paymentMethods">;

const PAGE_SIZE = 50;

const SYNC_STATUS: Record<LocalCashMovement["syncStatus"], { label: string; icon: typeof Clock; className: string }> = {
  pending: { label: "Pendiente de envío", icon: Clock, className: "bg-warning/15 text-warning" },
  synced: { label: "Enviado", icon: CircleCheck, className: "bg-success/10 text-success" },
  rejected: { label: "Rechazado", icon: CircleAlert, className: "bg-destructive/10 text-destructive" },
};

/** Today's Lima day, refreshed every minute so the summary rolls over at midnight. */
function useLimaToday(): string {
  const [today, setToday] = useState(() => toLimaDateString(Date.now()));
  useEffect(() => {
    const timer = window.setInterval(() => setToday(toLimaDateString(Date.now())), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return today;
}

/** /pos/cash: movements are recorded in the name of the seller who unlocked the POS. */
export function CashPage() {
  const { seller } = usePosSession();
  const bootstrap = useBootstrap();
  if (!bootstrap) return null;
  return seller ? <CashScreen bootstrap={bootstrap} seller={seller} /> : <PinLock />;
}

/**
 * Cash of the register: record ingresos and salidas (offline too), see
 * today's expected cash, collect open loans and follow each movement's sync.
 */
function CashScreen({ bootstrap, seller }: { bootstrap: Bootstrap; seller: LocalSeller }) {
  const print = usePrintCashMovement();
  const today = useLimaToday();
  const movements = useCashMovements();
  const bootstrapAt = useBootstrapAt();
  const paymentMethods = usePaymentMethods();
  const deactivated = useDeactivated();
  const todaysNotes = useLiveQuery(() => {
    const { start, end } = limaDayRange(today, today);
    return localDb.saleNotes.where("issuedAt").between(start.toISOString(), end.toISOString(), true, false).toArray();
  }, [today]);

  const [dialogForm, setDialogForm] = useState<CashMovementForm | null>(null);
  const [limit, setLimit] = useState(PAGE_SIZE);

  const registerId = bootstrap.register.id;
  const summary = useMemo(
    () =>
      todaysNotes && movements && paymentMethods
        ? summarizeCashDay({ day: today, registerId, saleNotes: todaysNotes, movements, paymentMethods })
        : undefined,
    [today, registerId, todaysNotes, movements, paymentMethods],
  );
  const openLoans = useMemo(
    () =>
      movements && bootstrapAt !== undefined
        ? openLoansView({
            // Bootstraps stored before cash movements existed have no `openLoans`.
            serverLoans: bootstrap.openLoans ?? [],
            bootstrapAt: bootstrapAt ?? undefined,
            movements,
            registerId,
          })
        : undefined,
    [movements, bootstrapAt, bootstrap.openLoans, registerId],
  );

  async function save(form: CashMovementForm, check: Extract<CashMovementFormCheck, { ok: true }>) {
    const input: CashMovementInput = {
      id: newId(),
      storeId: bootstrap.store.id,
      registerId,
      userId: seller.id,
      direction: form.direction,
      reason: form.reason,
      amount: check.amount,
      counterparty: check.counterparty,
      note: check.note,
      relatedMovementId: check.relatedMovementId,
      occurredAt: new Date().toISOString(),
    };
    // Same validation as the server, so a stored movement is never rejected for its shape.
    const parsed = cashMovementInputSchema.safeParse(input);
    if (!parsed.success) {
      toast.error("El movimiento tiene datos inválidos. Revisa el monto y los nombres.");
      return;
    }
    try {
      const movement = await recordCashMovement(parsed.data, seller.name);
      setDialogForm(null);
      toast.success(
        movement.direction === "in"
          ? `Ingreso de ${formatPEN(movement.amount)} registrado`
          : `Salida de ${formatPEN(movement.amount)} registrada`,
        { action: { label: "Imprimir", onClick: () => print(movement) } },
      );
      void runSync();
    } catch (error) {
      console.error(error);
      toast.error("No se pudo guardar el movimiento en este dispositivo. Inténtalo de nuevo.");
    }
  }

  const visible = movements?.slice(0, limit);
  const openLoanIds = new Set(openLoans?.map((loan) => loan.id));
  /**
   * Collection state of a loan row. Unknown while the open loans load, and for
   * loans of another register that this token cannot push (they never reach
   * the bootstrap, so missing from it does not mean paid back). A loan that
   * left the open loans is "repaid" only when this device recorded repayments
   * covering it; otherwise it was repaid elsewhere or voided by an admin, and
   * the POS cannot tell which, so it is just "closed".
   */
  const loanState = (movement: LocalCashMovement): LoanState | null => {
    if (movement.reason !== "loan" || movement.syncStatus === "rejected" || openLoans === undefined) return null;
    if (openLoanIds.has(movement.id)) return "open";
    if (movement.registerId !== registerId) return null;
    const repaidHere = (movements ?? [])
      .filter((m) => m.relatedMovementId === movement.id && m.syncStatus !== "rejected")
      .reduce((sum, m) => sum + m.amount, 0);
    return repaidHere >= movement.amount ? "repaid" : "closed";
  };

  return (
    <main className="mx-auto grid w-full max-w-6xl flex-1 content-start gap-4 p-4 lg:grid-cols-[24rem_1fr]">
      <div className="flex flex-wrap items-end justify-between gap-3 lg:col-span-2">
        <div>
          <h1 className="font-semibold text-2xl">Movimientos de caja</h1>
          <p className="text-muted-foreground text-sm">
            {bootstrap.register.name} · {bootstrap.register.series} · {seller.name}
          </p>
        </div>
        <Button
          className="h-14 px-6 text-base shadow-md shadow-primary/20"
          disabled={deactivated}
          onClick={() => setDialogForm(emptyCashMovementForm())}
        >
          <Plus aria-hidden />
          Registrar movimiento
        </Button>
      </div>

      <OtherRegisterNotice className="lg:col-span-2" />

      <div className="grid content-start gap-4">
        {summary ? (
          <CashDaySummaryCard summary={summary} />
        ) : (
          <p className="flex items-center gap-2 text-muted-foreground">
            <LoaderCircle className="size-5 animate-spin" aria-hidden />
            Calculando la caja de hoy…
          </p>
        )}
        <LoansSection loans={openLoans} disabled={deactivated} onRepay={(loan) => setDialogForm(repaymentForm(loan))} />
      </div>

      <section aria-labelledby="cash-moves-title" className="grid content-start gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="cash-moves-title" className="font-semibold text-lg">
            Movimientos
          </h2>
          <p className="text-muted-foreground text-sm">Se envían cuando haya conexión.</p>
        </div>
        {visible === undefined ? (
          <p className="flex items-center gap-2 text-muted-foreground">
            <LoaderCircle className="size-5 animate-spin" aria-hidden />
            Cargando movimientos…
          </p>
        ) : visible.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed p-10 text-center text-muted-foreground">
            <Wallet className="size-10" aria-hidden />
            <p>Aún no se registraron movimientos en este dispositivo.</p>
          </div>
        ) : (
          <ul aria-labelledby="cash-moves-title" className="grid gap-2">
            {visible.map((movement) => (
              <MovementRow
                key={movement.id}
                movement={movement}
                loanState={loanState(movement)}
                onPrint={() => print(movement)}
              />
            ))}
          </ul>
        )}
        {(movements?.length ?? 0) > limit && (
          <Button variant="outline" className="h-12 self-center px-6" onClick={() => setLimit(limit + PAGE_SIZE)}>
            Ver más
          </Button>
        )}
      </section>

      <CashMovementDialog
        initial={dialogForm}
        onClose={() => setDialogForm(null)}
        subtitle={`${bootstrap.register.name} · ${bootstrap.register.series} · ${seller.name}`}
        openLoans={openLoans ?? []}
        onSave={save}
      />
    </main>
  );
}

function LoansSection({
  loans,
  disabled,
  onRepay,
}: {
  loans: OpenLoanView[] | undefined;
  disabled?: boolean;
  onRepay: (loan: OpenLoanView) => void;
}) {
  return (
    <section aria-labelledby="cash-loans-title" className="grid gap-3 rounded-xl border bg-card p-4 shadow-sm">
      <div className="flex items-baseline justify-between gap-2">
        <h2 id="cash-loans-title" className="font-semibold text-lg">
          Préstamos por cobrar
        </h2>
        {loans && loans.length > 0 && (
          <span className="text-muted-foreground text-sm tabular-nums">
            {loans.length === 1 ? "1 abierto" : `${loans.length} abiertos`}
          </span>
        )}
      </div>
      {loans === undefined ? null : loans.length === 0 ? (
        <p className="text-muted-foreground text-sm">No hay préstamos pendientes.</p>
      ) : (
        <ul aria-labelledby="cash-loans-title" className="grid gap-2">
          {loans.map((loan) => (
            <li key={loan.id} className="grid gap-2 rounded-lg bg-muted/60 p-3">
              <div className="min-w-0">
                <p className="break-words">
                  <span className="font-semibold">{loan.counterparty}</span> debe{" "}
                  <span className="font-semibold tabular-nums">{formatPEN(loan.outstanding)}</span>
                  {loan.outstanding < loan.amount && (
                    <span className="text-muted-foreground text-sm tabular-nums"> de {formatPEN(loan.amount)}</span>
                  )}
                </p>
                <p className="text-muted-foreground text-sm">
                  {[formatLimaDateTime(loan.occurredAt), loan.registerName, loan.userName, loan.note]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <Button
                variant="outline"
                className="h-11 justify-self-start px-4"
                disabled={disabled}
                onClick={() => onRepay(loan)}
              >
                <HandCoins aria-hidden />
                Registrar devolución
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type LoanState = "open" | "repaid" | "closed";

function MovementRow({
  movement,
  loanState,
  onPrint,
}: {
  movement: LocalCashMovement;
  loanState: LoanState | null;
  onPrint: () => void;
}) {
  const status = SYNC_STATUS[movement.syncStatus];
  const StatusIcon = status.icon;
  const incoming = movement.direction === "in";

  return (
    <li className="grid grid-cols-[auto_1fr] items-center gap-3 rounded-xl border bg-card p-3 shadow-xs sm:grid-cols-[auto_1fr_auto]">
      <span
        aria-hidden
        className={cn(
          "flex size-10 items-center justify-center rounded-full font-bold text-lg",
          incoming ? "bg-success/10 text-success" : "bg-secondary text-primary",
        )}
      >
        {incoming ? "+" : "−"}
      </span>
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{CASH_MOVEMENT_REASON_LABELS[movement.reason]}</span>
          {loanState === "open" && <Badge className="bg-warning/15 text-warning">Por cobrar</Badge>}
          {loanState === "repaid" && <Badge className="bg-success/10 text-success">Devuelto</Badge>}
          {loanState === "closed" && <Badge variant="secondary">Cerrado</Badge>}
          <Badge className={status.className}>
            <StatusIcon aria-hidden />
            {status.label}
          </Badge>
        </div>
        <p className="break-words text-muted-foreground text-sm">
          {[formatLimaDateTime(movement.occurredAt), movement.counterparty, movement.note, movement.sellerName]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {movement.syncStatus === "rejected" && movement.rejectReason && (
          <p className="text-destructive text-sm" role="note">
            Motivo: {movement.rejectReason}
          </p>
        )}
      </div>
      <div className="col-start-2 flex flex-wrap items-center justify-between gap-2 sm:col-start-auto sm:justify-end">
        <span className={cn("font-semibold text-lg tabular-nums", incoming && "text-success")}>
          {incoming ? "+ " : "− "}
          {formatPEN(movement.amount)}
        </span>
        <ResendButton
          type="cash_movement.push"
          record={movement}
          summary={`${CASH_MOVEMENT_REASON_LABELS[movement.reason]} · ${formatPEN(movement.amount)} · ${formatLimaDateTime(movement.occurredAt)}`}
        />
        <Button
          variant="outline"
          size="icon-lg"
          className="size-11"
          onClick={onPrint}
          aria-label="Imprimir comprobante"
        >
          <Printer />
        </Button>
      </div>
    </li>
  );
}
