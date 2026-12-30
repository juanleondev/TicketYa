"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  DespatchGuide,
  IssueDespatchGuideResponse,
  TransferGuideRequest,
} from "@ticketya/erp-api/schemas/despatch-guides";
import { CircleCheckIcon } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { FormDialog, FormError } from "@/components/form/fields";
import { refreshStock } from "@/components/inventory/refresh-stock";
import { Button, buttonVariants } from "@/components/ui/button";
import { apiErrorStatus, InputError } from "@/lib/api";
import { formatDate } from "@/lib/dates";
import { GUIDES_PATH } from "@/lib/despatch-guides";
import { describeTransport, type Errors } from "@/lib/guide-form";
import { formatAddress } from "@/lib/parties";
import { formatQuantity } from "@/lib/stock";

/** Issues a guide after showing what it says. `T` is what the API needs. */
export function useIssuing<T extends TransferGuideRequest, Answer>(
  send: (json: T, headers: { headers: Record<string, string> }) => Promise<Answer>,
  onIssued: (answer: Answer) => void,
) {
  const client = useQueryClient();
  // The same for every attempt: after a lost answer, the guide may be issued.
  const [key] = useState(() => crypto.randomUUID());
  const [reviewing, setReviewing] = useState<T | null>(null);
  // An answer was lost. It stays though the error goes: with another form, it could be a second guide.
  const [unsure, setUnsure] = useState(false);
  const { mutate, reset, error, isPending, isSuccess } = useMutation({
    mutationFn: async (json: T) => {
      try {
        return await send(json, { headers: { "Idempotency-Key": key } });
      } catch (failure) {
        // An earlier attempt was issued, its answer was lost, and something changed since.
        if (apiErrorStatus(failure) !== 422) throw failure;
        throw new InputError("Esta guía ya se emitió con lo que escribiste antes. Búscala en Guías.");
      }
    },
    onSuccess: onIssued,
    onError: (failure) => {
      const status = apiErrorStatus(failure) ?? 500;
      if (status >= 500) setUnsure(true);
      // Somebody else may have sent a part.
      if (status === 409) void client.invalidateQueries({ queryKey: ["to-send"] });
    },
    // Also after an error: it may be issued, with only the answer lost.
    onSettled: () => refreshStock(client),
  });
  return {
    ...{ reviewing, setReviewing, unsure, mutate, error, isPending, isSuccess },
    /** What was wrong is being changed. */
    clearError: () => {
      if (error) reset();
    },
  };
}

/** The end of the form of any guide: what went wrong, the button, and the summary before issuing. */
export function IssueGuide<T extends TransferGuideRequest>({
  issuing: { reviewing, setReviewing, unsure, mutate, error, isPending },
  errors,
  disabled = false,
  readOnly,
  onReview,
  children,
}: {
  issuing: Omit<ReturnType<typeof useIssuing<T, unknown>>, "clearError">;
  errors: Errors;
  disabled?: boolean;
  /** Why it cannot be issued from here. */
  readOnly: string | null;
  onReview: () => void;
  /** The first rows of the summary. */
  children: (request: T) => ReactNode;
}) {
  return (
    <>
      {unsure && !isPending ? (
        <p role="alert" className="text-sm text-warning">
          Puede que la guía sí se haya emitido. Vuelve a emitirla desde aquí: nunca saldrán dos. Si sales de esta
          pantalla, búscala en Guías antes de hacer otra.
        </p>
      ) : null}
      {reviewing ? null : <FormError error={error} />}
      {Object.keys(errors).length > 0 ? (
        <p role="alert" className="text-destructive text-sm">
          Revisa lo que está marcado en rojo.
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button size="lg" className="h-11" onClick={onReview} disabled={isPending || disabled || readOnly !== null}>
          Revisar y emitir
        </Button>
        <p className={readOnly ? "text-sm text-warning" : "text-muted-foreground text-sm"}>
          {readOnly ?? "Todavía no se emite: primero verás un resumen."}
        </p>
      </div>
      {reviewing ? (
        <FormDialog
          title="¿Emitir esta guía?"
          description="Una vez emitida no se puede editar ni borrar."
          submitLabel="Emitir guía"
          pending={isPending}
          error={error}
          onClose={() => setReviewing(null)}
          onSubmit={() => mutate(reviewing)}
        >
          <dl className="grid gap-1.5 text-sm">
            {children(reviewing)}
            <Row label="Fecha">{formatDate(reviewing.transportDate)}</Row>
            <Row label="Lo lleva">{describeTransport(reviewing.transport)}</Row>
            <Row label="Peso">
              {formatQuantity(reviewing.grossWeight.value)} kg,{" "}
              {reviewing.packages === 1 ? "1 bulto" : `${reviewing.packages} bultos`}
            </Row>
          </dl>
        </FormDialog>
      ) : null}
    </>
  );
}

export const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex justify-between gap-4">
    <dt className="shrink-0 text-muted-foreground">{label}</dt>
    <dd className="min-w-0 break-words text-right">{children}</dd>
  </div>
);

/** What was issued, and what the user must know about it. */
export function IssuedGuide({
  guide,
  shortages = [],
  children,
}: {
  guide: DespatchGuide;
  shortages?: IssueDespatchGuideResponse["shortages"];
  /** What they may do next. */
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  // The form is gone, and with it the focus.
  useEffect(() => heading.current?.focus(), []);
  const nameOf = (productId: string) =>
    guide.lines.find((line) => line.productId === productId)?.description ?? "Un producto";
  return (
    <section aria-label="Guía emitida" className="max-w-xl rounded-xl border bg-card p-6 shadow-sm">
      <CircleCheckIcon className="size-10 text-success" aria-hidden />
      <h2 ref={heading} tabIndex={-1} className="mt-3 font-semibold text-xl outline-none">
        Guía{" "}
        <span className="tabular-nums">
          {guide.series}-{guide.number}
        </span>{" "}
        emitida
      </h2>
      <p className="mt-1 text-sm">
        Para {guide.recipient.name}, en {formatAddress(guide.destination)}.
      </p>
      <p className="mt-4 rounded-lg bg-warning/15 px-3 py-2 text-sm text-warning">
        Falta que SUNAT la acepte. Los productos solo pueden salir a la calle cuando la acepte.
      </p>
      {shortages.length > 0 ? (
        <ul className="mt-2 grid gap-1 rounded-lg bg-warning/15 px-3 py-2 text-sm text-warning">
          {shortages.map(({ productId, warehouseId, balance }) => (
            <li key={`${productId} ${warehouseId}`}>
              {nameOf(productId)}: el stock quedó en {formatQuantity(balance)}.
            </li>
          ))}
        </ul>
      ) : null}
      <div className="mt-6 flex flex-wrap gap-2">
        {children}
        <Link
          href={`${GUIDES_PATH}/${guide.id}`}
          className={buttonVariants({ variant: "outline", size: "lg", className: "h-11" })}
        >
          Ver la guía
        </Link>
      </div>
    </section>
  );
}
