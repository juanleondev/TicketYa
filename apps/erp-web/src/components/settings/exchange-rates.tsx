"use client";

import { useQuery } from "@tanstack/react-query";
import type { ExchangeRate } from "@ticketya/erp-api/schemas/exchange-rates";
import { toLimaDateString, toLimaExcelSerial } from "@ticketya/shared";
import { PlusIcon } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { ErrorState, PageHeader } from "@/components/common";
import { DateInput } from "@/components/form/date-input";
import { Field, FormDialog, TextField } from "@/components/form/fields";
import { DataList } from "@/components/list/data-list";
import { useWorkspace } from "@/components/shell/workspace";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { apiErrorMessage, apiErrorStatus, InputError, parseResponse } from "@/lib/api";
import { formatDate, isIsoDate } from "@/lib/dates";
import { parseRates } from "@/lib/exchange-rates";
import { text } from "@/lib/forms";
import type { Column, ListQuery } from "@/lib/list";
import { type Confirmation, ConfirmDialog, useSave } from "./branch-dialogs";

const SOURCES: Record<ExchangeRate["source"], string> = { sunat: "SUNAT", manual: "A mano" };
const both = ({ buy, sell }: ExchangeRate) => `compra ${buy}, venta ${sell}`;

/** The rate that applies on a day: its own, or the last one with a `notice`. A 404 when there is none. */
function useRateOf(date: string | null) {
  const { api } = useWorkspace();
  return useQuery({
    queryKey: ["exchange-rate", date],
    queryFn: () => parseResponse(api["exchange-rates"][":date"].$get({ param: { date: date ?? "" } })),
    enabled: date !== null,
  });
}

export function ExchangeRates() {
  const { api, session } = useWorkspace();
  const canEdit = session.roles.some((role) => role === "owner" || role === "accountant");
  const [editing, setEditing] = useState<{ rate: ExchangeRate | null } | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);

  const fetchPage = useCallback(
    async (query: ListQuery) => {
      const { rates, total } = await parseResponse(api["exchange-rates"].$get({ query }));
      return { rows: rates, total };
    },
    [api],
  );
  const columns = useMemo((): Column<ExchangeRate>[] => {
    const remove = (rate: ExchangeRate): Confirmation => {
      // The same for every attempt, so that repeating one whose answer was lost works.
      const headers = { "Idempotency-Key": crypto.randomUUID() };
      return {
        title: `¿Eliminar el tipo de cambio del ${formatDate(rate.date)}?`,
        description:
          "Ese día se usará el último que haya antes, y SUNAT no lo volverá a cargar. Lo que ya registraste no cambia.",
        label: "Eliminar",
        destructive: true,
        run: () => parseResponse(api["exchange-rates"][":date"].$delete({ param: { date: rate.date } }, { headers })),
      };
    };
    const number = (value: string) => <span className="tabular-nums">{value}</span>;
    return [
      {
        header: "Fecha",
        cell: ({ date }) => <span className="font-medium tabular-nums">{formatDate(date)}</span>,
        excel: ({ date }) => ({ type: "date", value: toLimaExcelSerial(`${date}T00:00:00-05:00`) }),
        width: 18,
      },
      {
        header: "Compra",
        cell: ({ buy }) => number(buy),
        excel: ({ buy }) => ({ type: "decimal", value: buy }),
        width: 12,
      },
      {
        header: "Venta",
        cell: ({ sell }) => number(sell),
        excel: ({ sell }) => ({ type: "decimal", value: sell }),
        width: 12,
      },
      {
        header: "Origen",
        cell: ({ source, enteredBy }) => (
          <Badge variant={source === "sunat" ? "secondary" : "outline"}>
            {SOURCES[source]}
            {enteredBy === session.user.id ? ", por ti" : ""}
          </Badge>
        ),
        excel: ({ source }) => SOURCES[source],
        width: 14,
        className: "w-full",
      },
      ...(canEdit
        ? [
            {
              header: "Acciones",
              cell: (rate: ExchangeRate) => (
                <div className="flex gap-1">
                  <Button
                    variant="ghost"
                    size="lg"
                    className="h-11 lg:h-9"
                    aria-label={`Corregir el ${formatDate(rate.date)}`}
                    onClick={() => setEditing({ rate })}
                  >
                    Corregir
                  </Button>
                  <Button
                    variant="ghost"
                    size="lg"
                    className="h-11 lg:h-9"
                    aria-label={`Eliminar el ${formatDate(rate.date)}`}
                    onClick={() => setConfirmation(remove(rate))}
                  >
                    Eliminar
                  </Button>
                </div>
              ),
            },
          ]
        : []),
    ];
  }, [api, canEdit, session.user.id]);

  return (
    <>
      <PageHeader
        title="Tipo de cambio"
        description="Soles por dólar. Lo cargamos de SUNAT cada mañana; si falta, regístralo a mano."
        actions={
          canEdit ? (
            <Button size="lg" className="h-11 lg:h-9" onClick={() => setEditing({ rate: null })}>
              <PlusIcon /> Registrar tipo de cambio
            </Button>
          ) : null
        }
      />
      <Today />
      <DataList
        queryKey={["exchange-rates"]}
        fetchPage={fetchPage}
        columns={columns}
        rowKey={({ date }) => date}
        dates
        exportName="tipo-de-cambio"
        empty={{
          title: "Todavía no hay tipos de cambio",
          description: "Solo los necesitas para comprar o vender en dólares.",
        }}
      />
      {editing ? <RateDialog rate={editing.rate} onClose={() => setEditing(null)} /> : null}
      {confirmation ? <ConfirmDialog confirmation={confirmation} onClose={() => setConfirmation(null)} /> : null}
    </>
  );
}

/** What an operation in dollars of today would use. */
function Today() {
  const today = toLimaDateString(new Date());
  const { data, isPending, error, refetch } = useRateOf(today);
  if (isPending) return <Skeleton className="mb-4 h-16 w-full" />;
  // 404: neither today nor the days before have one, and the API says who can register it.
  if (error && apiErrorStatus(error) !== 404) {
    return (
      <div className="mb-4">
        <ErrorState error={error} onRetry={() => refetch()} />
      </div>
    );
  }
  const warning = error ? apiErrorMessage(error) : data?.notice;
  return (
    <section aria-label="Hoy" className="mb-4 rounded-xl border bg-card p-4 shadow-sm">
      {data && !error ? (
        <dl className="flex flex-wrap gap-x-8 gap-y-2">
          {[
            ["Hoy", formatDate(today)],
            ["Compra", data.rate.buy],
            ["Venta", data.rate.sell],
          ].map(([label, value]) => (
            <div key={label}>
              <dt className="text-muted-foreground text-xs">{label}</dt>
              <dd className="font-semibold text-lg tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {warning ? (
        <p role="status" className="rounded-lg bg-warning/15 px-3 py-2 text-sm text-warning not-first:mt-3">
          {warning}
        </p>
      ) : null}
    </section>
  );
}

/** Without `rate`, for any day: also one that already has it, and then it says so before replacing it. */
function RateDialog({ rate, onClose }: { rate: ExchangeRate | null; onClose: () => void }) {
  const { api } = useWorkspace();
  const today = toLimaDateString(new Date());
  const [date, setDate] = useState(rate?.date ?? today);
  const valid = isIsoDate(date) && date <= today;
  const current = useRateOf(!rate && valid ? date : null).data?.rate;
  const save = useSave(async (data) => {
    if (!valid) throw new InputError("Escribe la fecha como dd/mm/aaaa, hasta hoy.");
    const json = parseRates(text(data, "buy"), text(data, "sell"));
    // Saved again, one of SUNAT would become typed by hand, and would not follow its corrections.
    if (rate && Number(json.buy) === Number(rate.buy) && Number(json.sell) === Number(rate.sell)) return null;
    return parseResponse(api["exchange-rates"][":date"].$put({ param: { date }, json }));
  }, onClose);
  const input = { required: true, inputMode: "decimal", maxLength: 7, placeholder: "0.000" } as const;
  return (
    <FormDialog
      title={rate ? `Corregir el tipo de cambio del ${formatDate(rate.date)}` : "Registrar tipo de cambio"}
      description={
        rate ? `Tiene ${both(rate)}. Lo que ya registraste con ese valor no cambia.` : "El que SUNAT publicó ese día."
      }
      submitLabel="Guardar"
      {...save}
    >
      {rate ? null : (
        <Field label="Fecha" htmlFor="date">
          <DateInput id="date" required readOnly={save.pending} value={date} onChange={setDate} />
        </Field>
      )}
      {current?.date === date ? (
        <p role="status" className="rounded-lg bg-warning/15 px-3 py-2 text-sm text-warning">
          El {formatDate(date)} ya tiene {both(current)}. Si guardas, lo reemplazas.
        </p>
      ) : null}
      <div className="grid grid-cols-2 gap-4">
        <TextField name="buy" label="Compra" defaultValue={rate?.buy} {...input} />
        <TextField name="sell" label="Venta" defaultValue={rate?.sell} {...input} />
      </div>
    </FormDialog>
  );
}
