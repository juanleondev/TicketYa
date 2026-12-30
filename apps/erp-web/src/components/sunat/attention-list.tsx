"use client";

import { useMutation } from "@tanstack/react-query";
import type { AttentionDocument } from "@ticketya/erp-api/schemas/sunat-attention";
import { toLimaExcelSerial } from "@ticketya/shared";
import { TriangleAlertIcon } from "lucide-react";
import Link from "next/link";
import { useCallback, useMemo } from "react";
import { EmptyState } from "@/components/common";
import { DataList } from "@/components/list/data-list";
import { useWorkspace } from "@/components/shell/workspace";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatAmount } from "@/lib/amounts";
import { apiErrorMessage, parseResponse } from "@/lib/api";
import { branchColumn } from "@/lib/branches";
import { formatDate } from "@/lib/dates";
import type { Column, ListQuery } from "@/lib/list";
import { canRetry, describeDeadline, describeIssues, describeSituation, type Sending } from "@/lib/sunat-attention";
import { explainIssues } from "@/lib/sunat-errors";
import { SendingPause } from "./sending-pause";
import { useAttention, useRefreshSending, waitForAnswer } from "./use-attention";

const TYPES = { factura: "Factura", boleta: "Boleta" };
const CURRENCY = { PEN: "S/", USD: "US$" };

type Row = AttentionDocument & { branchName: string };

const formatNumber = ({ series, number }: AttentionDocument) => `${series}-${number}`;

function columnsOf(sending: Sending, mayRetry: boolean, allBranches: boolean): Column<Row>[] {
  return [
    ...(allBranches ? [branchColumn<Row>()] : []),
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
    {
      header: "Fecha",
      excel: ({ issueDate }) => ({ type: "date", value: toLimaExcelSerial(`${issueDate}T00:00:00-05:00`) }),
      width: 14,
    },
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
        const { title, help } = describeSituation(row, sending, mayRetry);
        return (
          <div className="grid min-w-64 gap-1 whitespace-normal">
            <span className="font-medium">{title}</span>
            <Explained document={row} />
            {row.issues.length > 0 ? <span>{describeIssues(row.issues)}</span> : null}
            <span className="text-muted-foreground">{help}</span>
            {mayRetry && canRetry(row, sending) ? <Retry id={row.id} name={formatNumber(row)} /> : null}
          </div>
        );
      },
      excel: (row) => describeSituation(row, sending, mayRetry).title,
      width: 44,
      className: "w-full",
    },
    { header: "Explicación", excel: ({ issues }) => explainIssues(issues)?.problem, width: 50 },
    { header: "Detalle", excel: ({ issues }) => describeIssues(issues), width: 60 },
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

const FIX_LINK = "w-fit py-1 font-medium text-primary underline underline-offset-4";

/** Only what stopped has something to fix. */
function Explained({ document: { status, issues, customerId } }: { document: AttentionDocument }) {
  const explained = status === "rejected" || status === "needs_fix" ? explainIssues(issues) : null;
  if (!explained) return null;
  const { problem, fix, where } = explained;
  return (
    <>
      <span>
        {problem} {fix}
      </span>
      {where === "customer" && customerId ? (
        <Link href={`/customers/${customerId}`} className={FIX_LINK}>
          Ver cliente
        </Link>
      ) : null}
      {where === "products" ? (
        <Link href="/inventory/products" className={FIX_LINK}>
          Ver productos
        </Link>
      ) : null}
    </>
  );
}

function Retry({ id, name }: { id: string; name: string }) {
  const { api } = useWorkspace();
  const refresh = useRefreshSending();
  const retry = useMutation({
    mutationFn: async () => {
      await parseResponse(api["sales-documents"][":id"].sending.retry.$post({ param: { id } }));
      await waitForAnswer();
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
  const { api, session, company, branches, allBranches, branchFilter, readOnly } = useWorkspace();
  const isOwner = session.roles.includes("owner");
  const branchId = branchFilter?.branchId;
  const here = useAttention(branchId).data;
  const everywhere = useAttention().data;
  const sending = here?.sending ?? "on";
  const elsewhere = here && everywhere ? everywhere.total - here.total : 0;
  const mayRetry = readOnly === null && (isOwner || session.roles.includes("sales"));
  const columns = useMemo(() => columnsOf(sending, mayRetry, allBranches), [sending, mayRetry, allBranches]);
  const fetchPage = useCallback(
    async ({ page, pageSize }: ListQuery) => {
      const query = { page, pageSize, ...(branchId && { branchId }) };
      const { documents, total } = await parseResponse(api["sunat-attention"].$get({ query }));
      const nameOf = (id: string) => branches.find((branch) => branch.id === id)?.name ?? "Sucursal cerrada";
      return { rows: documents.map((row) => ({ ...row, branchName: nameOf(row.branchId) })), total };
    },
    [api, branchId, branches],
  );
  if (!company) return <EmptyState title="Primero registra tu empresa" />;
  if (!branchFilter) return <EmptyState title="Elige una sucursal" />;
  return (
    <>
      {isOwner ? <SendingPause /> : sending === "paused" ? <PausedForOthers /> : null}
      {sending === "not_ready" ? <NotReady isOwner={isOwner} /> : null}
      {elsewhere > 0 ? (
        <p className="mb-4 text-sm">
          Hay {elsewhere} más en otras sucursales. Elige otra arriba, en «Sucursal», para verlos.
        </p>
      ) : null}
      <DataList
        queryKey={["sunat-attention", branchId ?? "all"]}
        fetchPage={fetchPage}
        columns={columns}
        rowKey={({ id }) => id}
        exportName="comprobantes por revisar"
        empty={{
          title: sending === "on" ? "Todo está en orden" : "Todavía no hay comprobantes demorados",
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
      <AlertDescription>Avisa al dueño del negocio para que lo reanude. Puedes seguir vendiendo.</AlertDescription>
    </Alert>
  );
}

function NotReady({ isOwner }: { isOwner: boolean }) {
  return (
    <Alert variant="destructive" className="mb-6">
      <TriangleAlertIcon />
      <AlertTitle>La conexión con SUNAT no está lista</AlertTitle>
      <AlertDescription>
        No se está enviando nada.{" "}
        {isOwner ? (
          <Link href="/settings/sunat">Revisa tu certificado y tu usuario SOL.</Link>
        ) : (
          "Avisa al dueño del negocio para que revise el certificado."
        )}
      </AlertDescription>
    </Alert>
  );
}
