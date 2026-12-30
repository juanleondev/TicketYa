"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CountDetail, CountLine } from "@ticketya/erp-api/schemas/stock-counts";
import { formatLimaDateTime } from "@ticketya/shared";
import Link from "next/link";
import { useCallback, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { EmptyState, ErrorState, Notice, PageHeader } from "@/components/common";
import { FormDialog, TextField } from "@/components/form/fields";
import { DataList } from "@/components/list/data-list";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { apiErrorStatus, parseResponse } from "@/lib/api";
import { text } from "@/lib/forms";
import type { Column, ListQuery } from "@/lib/list";
import { formatChange, formatQuantity, isNegative } from "@/lib/stock";
import { COUNTS_PATH, clockOffset, describeScope, LINE_STATES } from "@/lib/stock-counts";
import { canMoveStock } from "@/lib/transfers";
import { cn } from "@/lib/utils";
import { BackLink } from "./back-link";
import { CountEntries, type EntriesHandle } from "./count-entries";
import { ImportDialog } from "./count-import";
import { CountStatus } from "./count-list";
import { refreshStock } from "./refresh-stock";

const countKey = (id: string) => ["stock-count", id.toLowerCase()];

export function CountDetails({ id }: { id: string }) {
  const { api } = useWorkspace();
  const isId = z.uuid().safeParse(id).success;
  const query = useQuery({
    queryKey: countKey(id),
    queryFn: async () => {
      const response = await api["stock-counts"][":id"].$get({ param: { id } });
      const offset = clockOffset(response.headers.get("date"), Date.now());
      return { ...(await parseResponse(response)), offset };
    },
    enabled: isId,
  });
  return (
    <>
      <BackLink href={COUNTS_PATH}>Conteos</BackLink>
      {content()}
    </>
  );

  function content() {
    if (!isId || apiErrorStatus(query.error) === 404) {
      return <EmptyState title="No encontramos este conteo" description="Puede que sea de una sucursal que no ves." />;
    }
    // With data, above it: a refresh that fails must not lose what is being typed.
    if (!query.data) {
      if (query.isError) return <ErrorState error={query.error} onRetry={query.refetch} />;
      return <Skeleton className="h-64 w-full" role="status" aria-label="Cargando" />;
    }
    return (
      <>
        {query.isError ? (
          <div className="mb-4">
            <ErrorState error={query.error} onRetry={query.refetch} />
          </div>
        ) : null}
        <CountData count={query.data.count} offset={query.data.offset} />
      </>
    );
  }
}

function CountData({ count, offset }: { count: CountDetail; offset: number | null }) {
  const { session, branch, branches, readOnly } = useWorkspace();
  const [open, setOpen] = useState<"apply" | "cancel" | "import" | null>(null);
  const [unsaved, setUnsaved] = useState(0);
  const [imported, setImported] = useState<{ saved: number; kept: number }>();
  const entries = useRef<EntriesHandle>(null);
  const { number, status, branchId, warehouse } = count;
  const branchName = branches.find((row) => row.id === branchId)?.name;
  const mayCount = status === "open" && canMoveStock(session.roles);
  const here = !readOnly && branch?.id === branchId;
  const place = [branchName, warehouse.name].filter(Boolean).join(", ");
  return (
    <>
      <PageHeader
        title={`Conteo N.º ${number}`}
        description={`${place} · ${describeScope(count)}`}
        actions={
          mayCount && here ? (
            <>
              <Button variant="outline" size="lg" className="h-11 lg:h-9" onClick={() => setOpen("cancel")}>
                Anular
              </Button>
              <Button variant="outline" size="lg" className="h-11 lg:h-9" onClick={() => setOpen("import")}>
                Importar de Excel
              </Button>
              <Button
                size="lg"
                className="h-11 lg:h-9"
                disabled={count.counted === 0 || unsaved > 0}
                onClick={() => setOpen("apply")}
              >
                Aplicar al stock
              </Button>
            </>
          ) : null
        }
      />
      <div className="grid gap-4">
        <dl className="grid grid-cols-2 gap-4 rounded-xl border bg-card p-4 text-sm md:p-6 lg:grid-cols-4">
          <div>
            <dt className="text-muted-foreground">Estado</dt>
            <dd className="mt-1">
              <CountStatus status={status} />
              <span className="mt-1 block text-muted-foreground tabular-nums">
                {formatLimaDateTime(count.appliedAt ?? count.cancelledAt ?? count.startedAt)}
              </span>
            </dd>
          </div>
          {status === "open" ? <Total label={LINE_STATES.pending} value={count.pending} /> : null}
          <Total label={LINE_STATES.counted} value={count.counted} />
          <Total label={LINE_STATES.different} value={count.different} warn={count.different > 0} />
          {count.note ? <Text label="Nota">{count.note}</Text> : null}
          {count.cancelReason ? <Text label="Por qué se anuló">{count.cancelReason}</Text> : null}
        </dl>
        {status === "cancelled" ? <Notice title="Este conteo se anuló">No cambió el stock.</Notice> : null}
        {status === "open" && imported ? (
          <p role="status" className="text-sm text-success">
            {imported.saved === 1
              ? "Se importó 1 producto."
              : `Se importaron ${imported.saved.toLocaleString("es-PE")} productos.`}
            {imported.kept > 0
              ? ` Con la misma cantidad que ya tenían, y la hora en que se contaron: ${products(imported.kept)}.`
              : ""}
          </p>
        ) : null}
        {mayCount && !here ? (
          <p className="text-muted-foreground text-sm">
            {branch?.id === branchId && readOnly
              ? readOnly
              : `Para contar o aplicarlo, ve a la sucursal ${branchName ?? "del conteo"}.`}
          </p>
        ) : null}
        <CountEntries ref={entries} count={count} offset={offset} here={mayCount && here} onUnsaved={setUnsaved} />
        <Lines count={count} onCount={mayCount && here ? (line) => entries.current?.add(line) : undefined} />
      </div>
      {open === "apply" ? <ApplyDialog count={count} onClose={() => setOpen(null)} /> : null}
      {open === "import" ? (
        <ImportDialog
          count={count}
          onClose={() => setOpen(null)}
          onSaved={(saved, kept) => {
            setImported({ saved, kept });
            setOpen(null);
          }}
        />
      ) : null}
      {open === "cancel" ? <CancelDialog count={count} unsaved={unsaved} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

function Total({ label, value, warn = false }: { label: string; value: number; warn?: boolean }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn("font-semibold text-2xl tabular-nums", warn && "text-warning")}>
        {value.toLocaleString("es-PE")}
      </dd>
    </div>
  );
}

const Text = ({ label, children }: { label: string; children: string }) => (
  <div className="col-span-full">
    <dt className="text-muted-foreground">{label}</dt>
    <dd className="mt-0.5 break-words">{children}</dd>
  </div>
);

const decimal = (value: string | null) => (value === null ? null : ({ type: "decimal", value } as const));

const columnsOf = (onCount?: (line: CountLine) => void): Column<CountLine>[] => [
  {
    header: "Producto",
    cell: ({ product }) => (
      <>
        <Link
          href={`/inventory/stock/${product.id}`}
          className="line-clamp-3 whitespace-normal font-medium text-primary underline-offset-4 hover:underline"
        >
          {product.name}
        </Link>
        <span className="block truncate text-muted-foreground tabular-nums">
          {[product.code, product.sku, product.unit].filter(Boolean).join(" · ")}
        </span>
      </>
    ),
    excel: ({ product }) => product.name,
    width: 40,
    className: "w-full max-w-0 min-w-48",
  },
  { header: "Código", excel: ({ product }) => product.code, width: 12 },
  { header: "Código comercial", excel: ({ product }) => product.sku, width: 18 },
  { header: "Unidad", excel: ({ product }) => product.unit, width: 12 },
  {
    header: "Contado",
    cell: ({ countedQuantity }) => (
      <span className="font-medium tabular-nums">
        {countedQuantity === null ? "—" : formatQuantity(countedQuantity)}
      </span>
    ),
    excel: ({ countedQuantity }) => decimal(countedQuantity),
    width: 12,
    className: "text-right",
  },
  {
    header: "Sistema",
    cell: ({ expectedQuantity }) => <span className="tabular-nums">{formatQuantity(expectedQuantity)}</span>,
    excel: ({ expectedQuantity }) => decimal(expectedQuantity),
    width: 12,
    className: "text-right",
  },
  {
    header: "Diferencia",
    cell: ({ difference }) =>
      difference === null ? null : Number(difference) === 0 ? (
        <span className="text-muted-foreground">Igual</span>
      ) : (
        <span className={cn("font-medium tabular-nums", isNegative(difference) ? "text-destructive" : "text-warning")}>
          {formatChange(difference)}
        </span>
      ),
    excel: ({ difference }) => decimal(difference),
    width: 12,
    className: "text-right",
  },
  ...(onCount
    ? [
        {
          header: "Acción",
          cell: (line: CountLine) => (
            <Button
              variant="ghost"
              size="lg"
              className="h-11 lg:h-9"
              aria-label={`${line.countedQuantity === null ? "Contar" : "Corregir"} ${line.product.name}`}
              onClick={() => onCount(line)}
            >
              {line.countedQuantity === null ? "Contar" : "Corregir"}
            </Button>
          ),
        },
      ]
    : []),
];

function Lines({
  count: { id, number, status },
  onCount,
}: {
  count: CountDetail;
  onCount?: (line: CountLine) => void;
}) {
  const { api } = useWorkspace();
  const canCount = onCount !== undefined;
  const latest = useRef(onCount);
  latest.current = onCount;
  const columns = useMemo(() => columnsOf(canCount ? (line) => latest.current?.(line) : undefined), [canCount]);
  const fetchPage = useCallback(
    async ({ state, ...query }: ListQuery) => {
      const { lines, total } = await parseResponse(
        api["stock-counts"][":id"].lines.$get({
          param: { id },
          query: { ...query, state: state as keyof typeof LINE_STATES | undefined },
        }),
      );
      return { rows: lines, total };
    },
    [api, id],
  );
  const { pending, ...counted } = LINE_STATES;
  return (
    <DataList
      queryKey={["stock-count-lines", id]}
      fetchPage={fetchPage}
      columns={columns}
      rowKey={({ product }) => product.id}
      search="Buscar por nombre, código o marca"
      selects={{ state: { label: "Mostrar", options: status === "open" ? { pending, ...counted } : counted } }}
      exportName={`conteo ${number}`}
      empty={{
        title: status === "open" ? "No hay productos para contar" : "No se contó ningún producto",
        description: status === "open" ? "Aquí verás los que tienen stock o están activos." : undefined,
      }}
    />
  );
}

const products = (count: number) => (count === 1 ? "1 producto" : `${count.toLocaleString("es-PE")} productos`);

function ApplyDialog({ count, onClose }: { count: CountDetail; onClose: () => void }) {
  const { api } = useWorkspace();
  const refresh = useRefreshCount(count.id);
  const apply = useMutation({
    mutationFn: () => parseResponse(api["stock-counts"][":id"].apply.$post({ param: { id: count.id } })),
    onSettled: refresh,
  });
  // What others counted since this page was loaded is applied too, so it has to be in the summary.
  const latest = useQuery({
    queryKey: ["stock-count-summary", count.id],
    queryFn: async () => (await parseResponse(api["stock-counts"][":id"].$get({ param: { id: count.id } }))).count,
    gcTime: 0,
    staleTime: 0,
    // Others may go on counting while they read it.
    refetchInterval: 5_000,
  });
  const { counted, different, pending } = latest.data ?? count;
  return (
    <FormDialog
      title={`¿Aplicar el conteo N.º ${count.number}?`}
      description={
        latest.data
          ? [
              different === 0
                ? "Todo lo contado coincide con el sistema."
                : `Se corregirá el stock de ${products(different)} de ${counted.toLocaleString("es-PE")} contados.`,
              pending > 0 ? `Falta contar ${products(pending)}: su stock se queda como está.` : "",
              "Después no se podrá contar más.",
            ]
              .filter(Boolean)
              .join(" ")
          : latest.isError
            ? "No pudimos revisar lo contado. Cierra e inténtalo de nuevo."
            : "Revisando lo contado…"
      }
      pending={apply.isPending || (latest.isFetching && !latest.data)}
      error={apply.error ?? latest.error}
      onClose={onClose}
      onSubmit={() => (latest.data ? apply.mutate(undefined, { onSuccess: onClose }) : latest.refetch())}
      submitLabel="Aplicar al stock"
    />
  );
}

function CancelDialog({ count, unsaved, onClose }: { count: CountDetail; unsaved: number; onClose: () => void }) {
  const { api } = useWorkspace();
  const refresh = useRefreshCount(count.id);
  const cancel = useMutation({
    mutationFn: (json: { reason: string }) =>
      parseResponse(api["stock-counts"][":id"].cancel.$post({ param: { id: count.id }, json })),
    onSettled: refresh,
  });
  return (
    <FormDialog
      title={`Anular el conteo N.º ${count.number}`}
      description={`El stock no cambia. Lo que se contó queda solo para consulta.${unsaved > 0 ? " Lo que falta guardar se pierde." : ""}`}
      pending={cancel.isPending}
      error={cancel.error}
      onClose={onClose}
      onSubmit={(data) => cancel.mutate({ reason: text(data, "reason") }, { onSuccess: onClose })}
      submitLabel="Anular conteo"
      destructive
    >
      <TextField name="reason" label="Motivo" required maxLength={500} />
    </FormDialog>
  );
}

/** Also after an error: someone else may have closed it, or only the answer was lost. */
function useRefreshCount(id: string) {
  const client = useQueryClient();
  return () => {
    refreshStock(client);
    client.invalidateQueries({ queryKey: ["stock"] });
    return client.invalidateQueries({ queryKey: countKey(id) });
  };
}
