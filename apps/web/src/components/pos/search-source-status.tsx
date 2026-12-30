"use client";

import { CloudOff, Database, LoaderCircle, Radio, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { SourceSearchStatus } from "@/lib/pos/use-live-search";
import { cn } from "@/lib/utils";

const spinner = <LoaderCircle className="size-5 shrink-0 animate-spin text-primary" aria-hidden />;

function StatusBar({ className, children }: { className: string; children: ReactNode }) {
  return (
    <div role="status" className={cn("flex min-h-14 items-center gap-3 rounded-xl px-4 py-1.5 text-sm", className)}>
      {children}
    </div>
  );
}

/** While a scanned code is confirmed; the field is already free for the next one. */
export function ScanStatus({ code, source, online }: { code: string; source: string; online: boolean }) {
  return (
    <StatusBar className="bg-secondary">
      {spinner}
      <span className="min-w-0 flex-1">{online ? `Buscando ${code} en ${source}…` : `Buscando ${code}…`}</span>
    </StatusBar>
  );
}

/** Says where the results come from, and lets the seller search the store's system for what the copy misses. */
export function SearchSourceStatus({
  status,
  source,
  query,
  count,
  skipped,
  copyAge,
  online,
  onAsk,
}: {
  status: SourceSearchStatus;
  source: string;
  query: string;
  count: number;
  /** The source has matches without a price in soles, which are not shown. */
  skipped: boolean;
  /** "hace 4 min", or null when the copy was never synced. */
  copyAge: string | null;
  online: boolean;
  /** Null when the source only answers about products the copy already has. */
  onAsk: (() => void) | null;
}) {
  const copy = copyAge ? `Precios guardados ${copyAge}.` : "Precios guardados.";

  if (status === "live") {
    let text = count > 0 ? `Resultados de ${source}, ahora mismo.` : `${source} no tiene «${query}».`;
    if (skipped) {
      text =
        count > 0 ? `${text} Hay más sin precio en soles.` : `${source} tiene «${query}», pero sin precio en soles.`;
    }
    return (
      <StatusBar className="bg-success/10">
        <Radio className="size-5 shrink-0 text-success" aria-hidden />
        <span className="min-w-0 flex-1">{text}</span>
      </StatusBar>
    );
  }
  if (!online) {
    return (
      <StatusBar className="bg-warning/15">
        <CloudOff className="size-5 shrink-0 text-warning" aria-hidden />
        <span className="min-w-0 flex-1">Sin conexión. {copy}</span>
      </StatusBar>
    );
  }
  if (status === "loading") {
    return (
      <StatusBar className="bg-secondary">
        {spinner}
        <span className="min-w-0 flex-1">Buscando en {source}…</span>
      </StatusBar>
    );
  }
  const failed = status === "failed";
  return (
    <StatusBar className={failed ? "bg-warning/15" : "bg-muted/60"}>
      {failed ? (
        <TriangleAlert className="size-5 shrink-0 text-warning" aria-hidden />
      ) : (
        <Database className="size-5 shrink-0 text-muted-foreground" aria-hidden />
      )}
      <span className="min-w-0 flex-1">
        {failed ? `${source} no responde. ${copy}` : `${copy} Abre un producto para confirmarlo en ${source}.`}
      </span>
      {onAsk && (
        <Button variant="outline" className="h-11 bg-card px-4" onClick={onAsk}>
          {failed ? "Reintentar" : `Buscar en ${source}`}
        </Button>
      )}
    </StatusBar>
  );
}
