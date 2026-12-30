"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { IgvRateResponse } from "@ticketya/erp-api/schemas/igv-rates";
import { toLimaDateString } from "@ticketya/shared";
import { useState } from "react";
import { ErrorState } from "@/components/common";
import { DateInput } from "@/components/form/date-input";
import { Field, FormDialog, Section, TextField } from "@/components/form/fields";
import { useWorkspace } from "@/components/shell/workspace";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { InputError, parseResponse } from "@/lib/api";
import { formatDate, isIsoDate } from "@/lib/dates";
import { text } from "@/lib/forms";

type Rate = IgvRateResponse["rate"];

/** `18.00` as `18%`, `10.50` as `10.5%`. */
const formatRate = (percentage: string) => `${percentage.replace(/\.?0+$/, "")}%`;

export function IgvSection({ canEdit }: { canEdit: boolean }) {
  const { api } = useWorkspace();
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [validFrom, setValidFrom] = useState("");
  const [removing, setRemoving] = useState<Rate | null>(null);
  const today = toLimaDateString(new Date());

  // With the day, so that a screen left open overnight asks which one applies today.
  const rates = useQuery({
    queryKey: ["igv-rates", today],
    queryFn: () => parseResponse(api["igv-rates"].$get()),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["igv-rates"] });
  const add = useMutation({
    mutationFn: async (data: FormData) => {
      if (!isIsoDate(validFrom) || validFrom < today) {
        throw new InputError("Escribe la fecha como dd/mm/aaaa, desde hoy en adelante.");
      }
      const percentage = text(data, "percentage").replace(",", ".");
      return parseResponse(api["igv-rates"].$post({ json: { percentage, validFrom } }));
    },
    // It may be refused for a rate that this screen does not show yet.
    onError: () => {
      refresh();
    },
    onSuccess: async () => {
      await refresh();
      setAdding(false);
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => parseResponse(api["igv-rates"][":id"].$delete({ param: { id } })),
    onError: () => {
      refresh();
    },
    onSuccess: async () => {
      await refresh();
      setRemoving(null);
    },
  });

  return (
    <Section
      title="IGV"
      description="Cada comprobante usa la tasa del día en que se emite. Los ya emitidos no cambian."
      actions={
        canEdit ? (
          <Button
            variant="outline"
            size="lg"
            onClick={() => {
              setValidFrom("");
              setAdding(true);
            }}
          >
            Programar cambio
          </Button>
        ) : null
      }
    >
      {rates.data ? (
        <ul className="divide-y rounded-lg border">
          {rates.data.rates.map((rate) => (
            <li key={rate.id} className="flex min-h-12 items-center gap-3 px-3 py-2 text-sm">
              <span className="w-16 font-medium tabular-nums">{formatRate(rate.percentage)}</span>
              <span className="text-muted-foreground tabular-nums">desde el {formatDate(rate.validFrom)}</span>
              {rate.id === rates.data.current?.id ? <Badge variant="secondary">Vigente</Badge> : null}
              {canEdit && rate.validFrom >= today ? (
                <Button
                  variant="ghost"
                  size="lg"
                  className="ml-auto"
                  aria-label={`Quitar la tasa desde el ${formatDate(rate.validFrom)}`}
                  onClick={() => setRemoving(rate)}
                >
                  Quitar
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : rates.isError ? (
        <ErrorState error={rates.error} onRetry={() => rates.refetch()} />
      ) : (
        <Skeleton className="h-12 w-full" />
      )}
      {adding ? (
        <FormDialog
          title="Programar un cambio de IGV"
          submitLabel="Guardar tasa"
          pending={add.isPending}
          error={add.error}
          onClose={() => {
            add.reset();
            setAdding(false);
          }}
          onSubmit={(data) => add.mutate(data)}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              name="percentage"
              label="Tasa (%)"
              required
              inputMode="decimal"
              maxLength={5}
              pattern="\d{1,2}([.,]\d{1,2})?"
              title="Un porcentaje con 2 decimales como máximo, por ejemplo 18 o 10.5."
            />
            <Field label="Rige desde" htmlFor="validFrom">
              <DateInput id="validFrom" required readOnly={add.isPending} value={validFrom} onChange={setValidFrom} />
            </Field>
          </div>
        </FormDialog>
      ) : null}
      {removing ? (
        <FormDialog
          title={`Quitar la tasa de ${formatRate(removing.percentage)}`}
          description={`Desde el ${formatDate(removing.validFrom)} seguirá la tasa anterior.`}
          submitLabel="Quitar tasa"
          destructive
          pending={remove.isPending}
          error={remove.error}
          onClose={() => {
            remove.reset();
            setRemoving(null);
          }}
          onSubmit={() => remove.mutate(removing.id)}
        />
      ) : null}
    </Section>
  );
}
