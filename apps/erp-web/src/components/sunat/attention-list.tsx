"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { AttentionDocument } from "@ticketya/erp-api/schemas/sunat-attention";
import { TriangleAlertIcon } from "lucide-react";
import { useCallback, useMemo } from "react";
import { EmptyState } from "@/components/common";
import { DataList } from "@/components/list/data-list";
import { useWorkspace } from "@/components/shell/workspace";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatAmount } from "@/lib/amounts";
import { apiErrorMessage, parseResponse } from "@/lib/api";
import { formatDate } from "@/lib/dates";
import type { Column, ListQuery } from "@/lib/list";
import { canRetry, describeDeadline, describeSituation } from "@/lib/sunat-attention";
import { SendingPause } from "./sending-pause";
import { ATTENTION_KEY, useAttention } from "./use-attention";

const TYPES = { factura: "Factura", boleta: "Boleta" };
const CURRENCY = { PEN: "S/", USD: "US$" };
/** What the sending usually takes: then the list says how it went. */
const SENDING_MS = 4000;

const formatNumber = ({ series, number }: AttentionDocument) => `${series}-${number}`;
const formatIssues = ({ issues }: AttentionDocument) =>
  issues.map(({ code, message }) => `${message} (código ${code})`).join(". ");

function columnsOf(paused: boolean, mayRetry: boolean): Column<AttentionDocument>[] {
  return [
    {
      header: "Comprobante",
      cell: (row) => (
        <>
          <span className="block whitespace-nowrap font-medium tabular-nums">{formatNumber(row)}</span>
          <span className="block whitespace-nowrap text-muted-foreground">
            {TYPES[row.type]} del {formatDate(row.issueDate)}
          </span>
        </>
      ),
      excel: formatNumber,
      width: 18,
    },
    { header: "Tipo", excel: ({ type }) => TYPES[type], width: 12 },
    { header: "Fecha", excel: ({ issueDate }) => formatDate(issueDate), width: 14 },
    {
      header: "Plazo",
      cell: (row) => {
        const deadline = describeDeadline(row);
        if (!deadline) return <span className="text-muted-foreground">—</span>;
        const urgent = row.reason === "due_soon" || row.reason === "late";
        return <Badge variant={urgent ? "destructive" : "secondary"}>{deadline}</Badge>;
      },
      excel: (row) => describeDeadline(row),
      width: 22,
    },
    {
      header: "Qué pasó",
      cell: (row) => {
        const { title, help } = describeSituation(row, paused);
        return (
          <div className="grid min-w-64 gap-1 whitespace-normal">
            <span className="font-medium">{title}</span>
            {row.issues.length > 0 ? <span>Respuesta de SUNAT: {formatIssues(row)}</span> : null}
            <span className="text-muted-foreground">{help}</span>
            {mayRetry && canRetry(row, paused) ? <Retry id={row.id} name={formatNumber(row)} /> : null}
          </div>
        );
      },
      excel: (row) => describeSituation(row, paused).title,
      width: 44,
      className: "w-full",
    },
    { header: "Respuesta de SUNAT", excel: formatIssues, width: 60 },
    {
      header: "Cliente",
      cell: ({ customerName }) => <span className="block max-w-48 truncate">{customerName ?? "Sin identificar"}</span>,
      excel: ({ customerName }) => customerName,
      width: 36,
    },
    {
      header: "Total",
      cell: ({ currency, total }) => (
        <span className="whitespace-nowrap tabular-nums">
          {CURRENCY[currency]} {formatAmount(total)}
        </span>
      ),
      excel: ({ total }) => ({ type: "decimal", value: total }),
      width: 14,
    },
    { header: "Moneda", excel: ({ currency }) => currency, width: 10 },
  ];
}

function Retry({ id, name }: { id: string; name: string }) {
  const { api } = useWorkspace();
  const queryClient = useQueryClient();
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ATTENTION_KEY });
    queryClient.invalidateQueries({ queryKey: ["list"] });
  };
  const retry = useMutation({
    mutationFn: async () => {
      await parseResponse(api["sales-documents"][":id"].sending.retry.$post({ param: { id } }));
      await new Promise((resolve) => setTimeout(resolve, SENDING_MS));
    },
    onSettled: refresh,
  });
  return (
    <div className="mt-1 flex flex-wrap items-center gap-2">
      <Button
        variant="outline"
        className="h-11 lg:h-8"
        aria-label={`Enviar ${name} otra vez`}
        disabled={retry.isPending}
        onClick={() => retry.mutate()}
      >
        {retry.isPending ? "Enviando…" : "Enviar otra vez"}
      </Button>
      {retry.error ? (
        <span role="alert" className="text-destructive">
          {apiErrorMessage(retry.error)}
        </span>
      ) : null}
    </div>
  );
}

export function AttentionList() {
  const { api, session, company, branchFilter, readOnly } = useWorkspace();
  const isOwner = session.roles.includes("owner");
  const paused = useAttention().data?.paused ?? false;
  const mayRetry = readOnly === null && (isOwner || session.roles.includes("sales"));
  const columns = useMemo(() => columnsOf(paused, mayRetry), [paused, mayRetry]);
  const branchId = branchFilter?.branchId;
  const fetchPage = useCallback(
    async ({ page, pageSize }: ListQuery) => {
      const query = { page, pageSize, ...(branchId && { branchId }) };
      const { documents, total } = await parseResponse(api["sunat-attention"].$get({ query }));
      return { rows: documents, total };
    },
    [api, branchId],
  );
  if (!company) return <EmptyState title="Primero registra tu empresa" />;
  if (!branchFilter) return <EmptyState title="Elige una sucursal" />;
  return (
    <>
      {isOwner ? <SendingPause /> : paused ? <PausedForOthers /> : null}
      <DataList
        queryKey={["sunat-attention", branchId ?? "all"]}
        fetchPage={fetchPage}
        columns={columns}
        rowKey={({ id }) => id}
        exportName="comprobantes por revisar"
        empty={{
          title: "Todo está en orden",
          description: "Aquí verás los comprobantes que SUNAT rechace, los demorados y los que estén por vencer.",
        }}
      />
    </>
  );
}

function PausedForOthers() {
  return (
    <Alert variant="destructive" className="mb-6">
      <TriangleAlertIcon />
      <AlertTitle>El envío a SUNAT está en pausa</AlertTitle>
      <AlertDescription>
        Avisa al dueño del negocio: solo él o ella puede reanudarlo. Puedes seguir vendiendo.
      </AlertDescription>
    </Alert>
  );
}
