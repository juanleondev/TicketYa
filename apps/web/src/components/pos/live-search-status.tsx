"use client";

import { CloudOff, LoaderCircle, Radio, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { LiveStatus } from "@/lib/pos/use-live-search";
import { cn } from "@/lib/utils";

/** Tells the seller where the results come from: the store's system or the copy, and how old it is. */
export function LiveSearchStatus({
  status,
  source,
  query,
  count,
  similar,
  skipped,
  copyAge,
  onRetry,
}: {
  status: LiveStatus;
  source: string;
  query: string;
  count: number;
  /** The source has nothing with that text and these are similar products of the copy. */
  similar: boolean;
  /** The source has matches without a price in soles, which are not shown. */
  skipped: boolean;
  /** "hace 4 min", or null when the copy was never synced. */
  copyAge: string | null;
  onRetry: () => void;
}) {
  if (status === "disabled" || status === "idle") return null;
  const copy = copyAge ? `la copia de ${copyAge}` : "la copia guardada";

  let icon: ReactNode;
  let text: string;
  if (status === "loading") {
    icon = <LoaderCircle className="size-5 animate-spin text-primary" aria-hidden />;
    text = `Buscando en ${source}…`;
  } else if (status === "live") {
    icon = <Radio className="size-5 text-success" aria-hidden />;
    if (skipped && (similar || count === 0)) {
      text = `${source} tiene «${query}», pero sin precio en soles.${similar ? " Mira estos parecidos." : ""}`;
    } else if (skipped) text = `Precios de ${source}, ahora mismo. Hay más sin precio en soles.`;
    else if (similar) text = `«${query}» no está así en ${source}. Mira estos parecidos.`;
    else text = count > 0 ? `Precios de ${source}, ahora mismo.` : `${source} no tiene «${query}».`;
  } else if (status === "copy") {
    icon = <TriangleAlert className="size-5 text-warning" aria-hidden />;
    text = `${source} no responde. Estás viendo ${copy}.`;
  } else {
    icon = <CloudOff className="size-5 text-warning" aria-hidden />;
    text = `Sin conexión. Estás viendo ${copy}.`;
  }

  return (
    <div
      role="status"
      className={cn(
        "flex min-h-14 items-center gap-3 rounded-xl px-4 py-1.5 text-sm",
        status === "loading" && "bg-secondary",
        status === "live" && "bg-success/10",
        (status === "copy" || status === "offline") && "bg-warning/15",
      )}
    >
      {icon}
      <span className="min-w-0 flex-1">{text}</span>
      {status === "copy" && (
        <Button variant="outline" className="h-11 bg-card px-4" onClick={onRetry}>
          Reintentar
        </Button>
      )}
    </div>
  );
}
