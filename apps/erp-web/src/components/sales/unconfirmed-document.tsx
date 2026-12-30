"use client";

import { formatLimaDateTime } from "@ticketya/shared";
import { Loader2Icon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import { FormDialog, FormError } from "@/components/form/fields";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/lib/amounts";
import type { SentDocument } from "@/lib/issuing";
import { DOCUMENT_TYPES } from "@/lib/sales-document";

/** The answer never arrived. Nothing else is issued until the same request, sent again, says what happened. */
export function UnconfirmedDocument({
  document: { summary },
  sending,
  error,
  onRetry,
  onGiveUp,
}: {
  document: SentDocument;
  sending: boolean;
  error: unknown;
  onRetry: () => void;
  onGiveUp: () => void;
}) {
  const [leaving, setLeaving] = useState(false);
  const type = DOCUMENT_TYPES[summary.type].toLowerCase();
  return (
    <section aria-label="Comprobante sin confirmar" className="max-w-xl rounded-xl border bg-card p-6 shadow-sm">
      <TriangleAlertIcon className="size-10 text-warning" aria-hidden />
      <h2 className="mt-3 font-semibold text-xl">No sabemos si la {type} se emitió</h2>
      <p className="mt-1 text-sm">
        La enviaste el {formatLimaDateTime(summary.sentAt)} por{" "}
        <span className="font-medium tabular-nums">{formatMoney(summary.total, summary.currency)}</span>, en{" "}
        {summary.branchName}, y no llegó la respuesta.
      </p>
      <p className="mt-2 text-muted-foreground text-sm">
        Al reintentar te mostramos la que ya se emitió o, si no llegó, la emitimos ahora. Nunca saldrán dos.
      </p>
      <div className="mt-4 empty:hidden">{sending ? null : <FormError error={error} />}</div>
      <div className="mt-6 flex flex-wrap gap-2">
        <Button size="lg" className="h-11" onClick={onRetry} disabled={sending}>
          {sending ? <Loader2Icon className="animate-spin" aria-hidden /> : null}
          Reintentar
        </Button>
        <Button variant="ghost" size="lg" className="h-11" onClick={() => setLeaving(true)} disabled={sending}>
          Dejarla así
        </Button>
      </div>
      {leaving ? (
        <FormDialog
          title="¿Dejar de averiguarlo?"
          description={`Puede que la ${type} ya esté emitida. Antes de hacer otra por la misma venta, confírmalo con el dueño en el Historial de cambios.`}
          submitLabel="Dejarla así"
          destructive
          pending={false}
          error={null}
          onClose={() => setLeaving(false)}
          onSubmit={onGiveUp}
        />
      ) : null}
    </section>
  );
}
