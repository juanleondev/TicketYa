"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Count, StartCountRequest } from "@ticketya/erp-api/schemas/stock-counts";
import { formatLimaDateTime, toLimaExcelSerial } from "@ticketya/shared";
import { PlusIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import { PageHeader } from "@/components/common";
import { Field, FormDialog, TextField } from "@/components/form/fields";
import { DataList } from "@/components/list/data-list";
import { useFamilies } from "@/components/products/queries";
import { useWorkspace } from "@/components/shell/workspace";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { parseResponse } from "@/lib/api";
import { type Branch, branchColumn } from "@/lib/branches";
import { optionalText, text } from "@/lib/forms";
import type { Column, ListQuery } from "@/lib/list";
import { useSaveKey } from "@/lib/save-key";
import { COUNT_STATUSES, COUNTS_PATH, describeScope } from "@/lib/stock-counts";
import { canMoveStock } from "@/lib/transfers";
import { useBranchNotice } from "./branch-notice";
import { refreshStock } from "./refresh-stock";

type Row = Count & { branchName: string };

export function CountStatus({ status }: Pick<Count, "status">) {
  const color = {
    open: "bg-warning/15 text-warning",
    applied: "bg-success/10 text-success",
    cancelled: "bg-muted text-muted-foreground",
  }[status];
  return <Badge className={color}>{COUNT_STATUSES[status]}</Badge>;
}

const dateCell = (date: string | null) => (date ? ({ type: "date", value: toLimaExcelSerial(date) } as const) : null);

const columnsOf = (allBranches: boolean): Column<Row>[] => [
  {
    header: "Conteo",
    cell: ({ id, number }) => (
      <Link
        href={`${COUNTS_PATH}/${id}`}
        className="font-medium text-primary tabular-nums underline-offset-4 hover:underline"
      >
        N.º {number}
      </Link>
    ),
    excel: ({ number }) => number,
    width: 10,
  },
  {
    header: "Empezó",
    cell: ({ startedAt }) => <span className="tabular-nums">{formatLimaDateTime(startedAt)}</span>,
    excel: ({ startedAt }) => dateCell(startedAt),
    width: 18,
  },
  ...(allBranches ? [branchColumn<Row>()] : []),
  { header: "Almacén", cell: ({ warehouse }) => warehouse.name, excel: ({ warehouse }) => warehouse.name, width: 24 },
  {
    header: "Qué se cuenta",
    cell: (count) => (
      <>
        {describeScope(count)}
        {count.note ? <span className="block truncate text-muted-foreground">{count.note}</span> : null}
      </>
    ),
    excel: describeScope,
    width: 24,
    className: "w-full max-w-0 min-w-40",
  },
  {
    header: "Estado",
    cell: ({ status }) => <CountStatus status={status} />,
    excel: ({ status }) => COUNT_STATUSES[status],
    width: 12,
  },
  { header: "Aplicado", excel: ({ appliedAt }) => dateCell(appliedAt), width: 18 },
  { header: "Anulado", excel: ({ cancelledAt }) => dateCell(cancelledAt), width: 18 },
  {
    header: "Notas",
    excel: ({ note, cancelReason }) => [note, cancelReason].filter(Boolean).join(" · "),
    width: 50,
  },
];

export function CountList() {
  const { api, session, branch, branches, branchFilter, allBranches, readOnly } = useWorkspace();
  const notice = useBranchNotice();
  // With the branch it was opened for.
  const [starting, setStarting] = useState<Branch | null>(null);
  const columns = useMemo(() => columnsOf(allBranches), [allBranches]);
  const fetchPage = useCallback(
    async ({ status, ...query }: ListQuery) => {
      const { counts, total } = await parseResponse(
        api["stock-counts"].$get({
          query: { ...query, ...branchFilter, status: status as Count["status"] | undefined },
        }),
      );
      const nameOf = (id: string) => branches.find((row) => row.id === id)?.name ?? "Sucursal cerrada";
      return { rows: counts.map((row) => ({ ...row, branchName: nameOf(row.branchId) })), total };
    },
    [api, branchFilter, branches],
  );
  return (
    <>
      <PageHeader
        title="Conteos"
        description="Compara lo que hay en el almacén con el sistema. Puedes seguir vendiendo mientras cuentas."
        actions={
          branch && !notice && canMoveStock(session.roles) && !readOnly ? (
            <Button size="lg" className="h-11 lg:h-9" onClick={() => setStarting(branch)}>
              <PlusIcon /> Empezar conteo
            </Button>
          ) : null
        }
      />
      {notice ?? (
        <DataList
          queryKey={["stock-counts", branchFilter?.branchId ?? "all"]}
          fetchPage={fetchPage}
          columns={columns}
          rowKey={({ id }) => id}
          selects={{ status: { label: "Estado", options: COUNT_STATUSES } }}
          exportName={`conteos ${branch?.name ?? "todas las sucursales"}`}
          empty={{
            title: branch ? `Todavía no hay conteos en ${branch.name}` : "Todavía no hay conteos",
            description: "Empieza uno para revisar cuánto hay en realidad.",
          }}
        />
      )}
      {starting ? <StartDialog branch={starting} onClose={() => setStarting(null)} /> : null}
    </>
  );
}

function StartDialog({ branch, onClose }: { branch: Branch; onClose: () => void }) {
  const { api } = useWorkspace();
  const router = useRouter();
  const client = useQueryClient();
  const keyOf = useSaveKey();
  const warehouses = useQuery({
    queryKey: ["warehouses", branch.id],
    queryFn: async () => (await parseResponse(api.warehouses.$get({ query: { branchId: branch.id } }))).warehouses,
  });
  const families = useFamilies();
  const start = useMutation({
    mutationFn: (json: StartCountRequest) => parseResponse(api["stock-counts"].$post({ json }, keyOf(json))),
    onSettled: () => refreshStock(client),
  });
  const failed = [warehouses, families].find((query) => query.isError && !query.data);
  const loading = !warehouses.data || !families.data;
  return (
    <FormDialog
      title="Empezar conteo"
      description={`En ${branch.name}. Nada se bloquea: lo que se venda mientras cuentas no aparece como diferencia.`}
      pending={start.isPending || start.isSuccess || (loading && !failed)}
      error={start.error ?? failed?.error}
      onClose={onClose}
      onSubmit={(data) => {
        if (loading) {
          if (warehouses.isError) warehouses.refetch();
          if (families.isError) families.refetch();
          return;
        }
        const json = {
          warehouseId: text(data, "warehouseId"),
          familyId: optionalText(data, "familyId"),
          note: optionalText(data, "note"),
        };
        start.mutate(json, { onSuccess: ({ count }) => router.push(`${COUNTS_PATH}/${count.id}`) });
      }}
      submitLabel="Empezar"
    >
      <Field label="Almacén" htmlFor="warehouseId">
        <NativeSelect
          // Again once they arrive: the default one is only read when it is drawn.
          key={warehouses.data ? "ready" : "loading"}
          id="warehouseId"
          name="warehouseId"
          className="h-11 w-full lg:h-9"
          required
          disabled={!warehouses.data}
          defaultValue={warehouses.data?.find(({ isDefault }) => isDefault)?.id}
        >
          {(warehouses.data ?? []).map(({ id, name }) => (
            <NativeSelectOption key={id} value={id}>
              {name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Field>
      <Field label="Qué vas a contar" htmlFor="familyId" hint="Por familias puedes contar un poco cada día.">
        <NativeSelect id="familyId" name="familyId" className="h-11 w-full lg:h-9" disabled={!families.data}>
          <NativeSelectOption value="">Todos los productos</NativeSelectOption>
          {(families.data ?? []).map(({ id, name }) => (
            <NativeSelectOption key={id} value={id}>
              {name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Field>
      <TextField name="note" label="Nota (opcional)" maxLength={500} />
    </FormDialog>
  );
}
