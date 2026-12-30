"use client";

import { formatLimaDateTime } from "@ticketya/shared";
import { CircleAlert, CloudOff, RefreshCw, TriangleAlert, Wifi } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  useHeldCount,
  useLastSyncAt,
  useOnline,
  useOtherRegisterUnsent,
  useRejectedCashCount,
  useRejectedCount,
  useSyncState,
  useUnsent,
} from "@/lib/pos/hooks";
import { runSync } from "@/lib/pos/sync-engine";
import { unsentTotal } from "@/lib/pos/unsent";
import { cn } from "@/lib/utils";

export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

export function formatSince(iso: string, now: number): string {
  const minutes = Math.floor((now - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return "hace un momento";
  if (minutes < 60) return `hace ${minutes} min`;
  if (minutes < 24 * 60) return `hace ${Math.floor(minutes / 60)} h`;
  return formatLimaDateTime(iso);
}

/** Connection, pending and rejected notes and cash movements and last sync, with a manual "sync now" button. */
export function SyncIndicator() {
  const online = useOnline();
  const { notes: pending, movements: pendingCash } = useUnsent() ?? { notes: 0, movements: 0 };
  const otherRegister = useOtherRegisterUnsent();
  const otherPending = otherRegister ? unsentTotal(otherRegister) : 0;
  const rejected = useRejectedCount();
  const rejectedCash = useRejectedCashCount();
  const held = useHeldCount();
  const lastSyncAt = useLastSyncAt();
  const { running, lastError } = useSyncState();
  const now = useNow(30_000);

  const lastSync = lastSyncAt ? `Sincronizado ${formatSince(lastSyncAt, now)}` : "Sin sincronizar";

  return (
    <div className="flex items-center gap-2 text-sm" aria-live="polite">
      <span
        className={cn(
          "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium",
          online ? "bg-success/10 text-success" : "bg-warning/15 text-warning",
        )}
      >
        {online ? <Wifi className="size-4" aria-hidden /> : <CloudOff className="size-4" aria-hidden />}
        {online ? "En línea" : "Sin conexión"}
      </span>
      {pending > 0 && (
        <span className="rounded-full bg-muted px-2.5 py-1 font-medium tabular-nums">
          {pending === 1 ? "1 nota pendiente" : `${pending} notas pendientes`}
        </span>
      )}
      {pendingCash > 0 && (
        <span className="rounded-full bg-muted px-2.5 py-1 font-medium tabular-nums">
          {pendingCash === 1 ? "1 movimiento pendiente" : `${pendingCash} movimientos pendientes`}
        </span>
      )}
      {otherPending > 0 && (
        <Link
          href="/pos/history"
          className="rounded-full bg-warning/15 px-2.5 py-1 font-medium text-warning tabular-nums hover:bg-warning/25"
        >
          Otra caja: {otherPending} por enviar
        </Link>
      )}
      {rejected > 0 && (
        <Link
          href="/pos/history?status=rejected"
          className="inline-flex items-center gap-1.5 rounded-full bg-destructive/10 px-2.5 py-1 font-medium text-destructive tabular-nums hover:bg-destructive/15"
        >
          <CircleAlert className="size-4" aria-hidden />
          {rejected === 1 ? "1 nota rechazada" : `${rejected} notas rechazadas`}
        </Link>
      )}
      {held > 0 && (
        <Link
          href="/pos/history?status=held"
          className="inline-flex items-center gap-1.5 rounded-full bg-warning/15 px-2.5 py-1 font-medium text-warning tabular-nums hover:bg-warning/25"
        >
          <CircleAlert className="size-4" aria-hidden />
          {held === 1 ? "1 nota por revisar" : `${held} notas por revisar`}
        </Link>
      )}
      {rejectedCash > 0 && (
        <Link
          href="/pos/cash"
          className="inline-flex items-center gap-1.5 rounded-full bg-destructive/10 px-2.5 py-1 font-medium text-destructive tabular-nums hover:bg-destructive/15"
        >
          <CircleAlert className="size-4" aria-hidden />
          {rejectedCash === 1 ? "1 movimiento rechazado" : `${rejectedCash} movimientos rechazados`}
        </Link>
      )}
      <span className="hidden text-muted-foreground xl:inline">{lastSync}</span>
      {lastError && online && (
        <span className="inline-flex items-center gap-1 text-destructive" title={lastError}>
          <TriangleAlert className="size-4" aria-hidden />
          <span className="sr-only md:not-sr-only">Error al sincronizar</span>
        </span>
      )}
      <Button
        variant="outline"
        size="icon-lg"
        onClick={() => void runSync()}
        disabled={running || !online}
        aria-label="Sincronizar ahora"
        title={lastError ?? lastSync}
      >
        <RefreshCw className={cn(running && "animate-spin")} />
      </Button>
    </div>
  );
}
