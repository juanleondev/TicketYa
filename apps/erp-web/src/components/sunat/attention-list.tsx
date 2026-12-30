"use client";

import type { AttentionDocument, SunatAttentionResponse } from "@ticketya/erp-api/schemas/sunat-attention";
import { toLimaExcelSerial } from "@ticketya/shared";
import { TriangleAlertIcon } from "lucide-react";
import Link from "next/link";
import { useCallback, useMemo, useState } from "react";
import { useDebtPlace } from "@/components/collections/collections-notice";
import { EmptyState } from "@/components/common";
import { DataList } from "@/components/list/data-list";
import { useIssuing } from "@/components/sales/use-issuing";
import { useWorkspace } from "@/components/shell/workspace";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatAmount } from "@/lib/amounts";
import { parseResponse } from "@/lib/api";
import { branchColumn } from "@/lib/branches";
import { closingsOf, isConflict } from "@/lib/close-document";
import { formatDate } from "@/lib/dates";
import { canIssueGuides } from "@/lib/despatch-guides";
import type { Column, ListQuery } from "@/lib/list";
import {
  canRetry,
  describeDeadline,
  describeIssues,
  describeSituation,
  type Sending,
  TYPES,
} from "@/lib/sunat-attention";
import { explainRefusal } from "@/lib/sunat-errors";
import { AttentionGuides } from "./attention-guides";
import { AttentionVoids } from "./attention-voids";
import { CloseDocumentDialog } from "./close-document";
import { CloseGuideDialog, type GuideToClose } from "./close-guide";
import { RetrySending } from "./retry-sending";
import { SendingPause } from "./sending-pause";
import { useAttention } from "./use-attention";

const CURRENCY = { PEN: "S/", USD: "US$" };

const CLOSED_BRANCH = "Sucursal cerrada";

type Row = AttentionDocument & { branchName: string };

const formatNumber = ({ series, number }: AttentionDocument) => `${series}-${number}`;

interface Rights {
  mayRetry: boolean;
  /** Opens the form to close one. Only for the owner. */
  onCloseDocument: ((row: Row) => void) | null;
}

function columnsOf(sending: Sending, { mayRetry, onCloseDocument }: Rights, allBranches: boolean): Column<Row>[] {
  return [
    ...(allBranches ? [branchColumn<Row>()] : []),
    {
      header: "Comprobante",
      cell: (row) => (
        <>
          <Link
            href={`/sales/${row.id}`}
            className="block whitespace-nowrap font-medium text-primary tabular-nums underline-offset-4 hover:underline"
          >
            {formatNumber(row)}
          </Link>
          <span className="block whitespace-nowrap text-muted-foreground">
            {TYPES[row.type]} del {formatDate(row.issueDate)}
          </span>
          {!allBranches && row.branchName === CLOSED_BRANCH ? (
            <span className="block text-muted-foreground">{CLOSED_BRANCH}</span>
          ) : null}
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
        const closing = row.fromRegister ? "not_yet" : onCloseDocument ? "here" : "owner";
        const { title, help } = describeSituation(
          isConflict(row) ? { ...row, status: "conflict" } : row,
          sending,
          mayRetry,
          closing,
        );
        return (
          <div className="grid min-w-64 gap-1 whitespace-normal">
            <span className="font-medium">{title}</span>
            <Explained document={row} />
            {row.issues.length > 0 ? <span>{describeIssues(row.issues)}</span> : null}
            <span className="text-muted-foreground">{help}</span>
            {mayRetry && canRetry(row, sending) ? <RetrySending id={row.id} name={formatNumber(row)} /> : null}
            {onCloseDocument && closingsOf(row).length > 0 ? (
              <Button
                variant="outline"
                className="h-11 w-fit lg:h-8"
                aria-label={`Cerrar ${formatNumber(row)}`}
                onClick={() => onCloseDocument(row)}
              >
                Cerrar
              </Button>
            ) : null}
          </div>
        );
      },
      excel: (row) =>
        describeSituation(isConflict(row) ? { ...row, status: "conflict" } : row, sending, mayRetry, "owner").title,
      width: 44,
      className: "w-full",
    },
    { header: "Explicación", excel: (row) => explainRefusal(row)?.problem, width: 50 },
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

function Explained({ document }: { document: AttentionDocument }) {
  const explained = explainRefusal(document);
  if (!explained) return null;
  const { problem, fix, where } = explained;
  return (
    <>
      <span>
        {problem} {fix}
      </span>
      {where === "customer" ? (
        <Link href={`/customers/${document.customerId}`} className={FIX_LINK}>
          Ver cliente
        </Link>
      ) : null}
      {where === "new_customer" ? (
        <Link href="/customers" className={FIX_LINK}>
          Ir a clientes
        </Link>
      ) : null}
    </>
  );
}

/** What needs attention, of any kind. */
const countAll = ({ total, voidTotal, guides }: SunatAttentionResponse) => total + voidTotal + guides.total;

export function AttentionList() {
  const { api, session, company, branches, allBranches, readOnly } = useWorkspace();
  // With one branch left, those of the closed ones too: nothing else would show them.
  const { branchFilter } = useDebtPlace();
  const { issued, seen, startAnother } = useIssuing();
  const isOwner = session.roles.includes("owner");
  const branchId = branchFilter?.branchId;
  const here = useAttention(branchId).data;
  const everywhere = useAttention().data;
  const sending = here?.sending ?? "on";
  const elsewhere = here && everywhere ? countAll(everywhere) - countAll(here) : 0;
  const mayRetry = readOnly === null && (isOwner || session.roles.includes("sales"));
  const nameOf = useCallback(
    (id: string) => branches.find((branch) => branch.id === id)?.name ?? CLOSED_BRANCH,
    [branches],
  );
  // The owner writes in every branch, also in the closed ones, and here nothing depends on the one chosen.
  const mayClose = isOwner && (allBranches || readOnly === null);
  const [closing, setClosing] = useState<Row | null>(null);
  const [closingGuide, setClosingGuide] = useState<GuideToClose | null>(null);
  const [issueAgain, setIssueAgain] = useState<string[]>([]);
  const columns = useMemo(
    () => columnsOf(sending, { mayRetry, onCloseDocument: mayClose ? setClosing : null }, allBranches),
    [sending, mayRetry, mayClose, allBranches],
  );
  const fetchPage = useCallback(
    async ({ page, pageSize }: ListQuery) => {
      const query = { page, pageSize, ...(branchId && { branchId }) };
      const { documents, total } = await parseResponse(api["sunat-attention"].$get({ query }));
      return { rows: documents.map((row) => ({ ...row, branchName: nameOf(row.branchId) })), total };
    },
    [api, branchId, nameOf],
  );
  if (!company) return <EmptyState title="Primero registra tu empresa" />;
  if (!branchFilter) return <EmptyState title="Elige una sucursal" />;
  return (
    <>
      {isOwner ? <SendingPause /> : null}
      {!isOwner && sending === "paused" ? (
        <PausedForOthers title="El envío a SUNAT está en pausa" meanwhile="Puedes seguir vendiendo." />
      ) : null}
      {!isOwner && here?.guides.sending === "paused" ? (
        <PausedForOthers
          title="El envío de guías a SUNAT está en pausa"
          meanwhile="Hasta entonces los productos no pueden salir con ellas."
        />
      ) : null}
      {sending === "not_ready" ? <NotReady isOwner={isOwner} /> : null}
      {elsewhere > 0 ? (
        <p className="mb-4 text-sm">
          Hay {elsewhere} más en otras sucursales. Elige otra arriba, en «Sucursal», para verlos.
        </p>
      ) : null}
      {here && here.guides.total > 0 ? (
        <AttentionGuides
          guides={here.guides}
          mayRetry={readOnly === null && canIssueGuides(session.roles)}
          onClose={mayClose ? setClosingGuide : null}
          branchName={allBranches ? nameOf : undefined}
        />
      ) : null}
      {here && here.voidTotal > 0 ? (
        <AttentionVoids
          voids={here.voids}
          total={here.voidTotal}
          sending={sending}
          isOwner={isOwner}
          branchName={allBranches ? nameOf : undefined}
        />
      ) : null}
      {issueAgain.length > 0 ? (
        <Alert className="mb-6">
          <AlertTitle>Cerraste {new Intl.ListFormat("es", { type: "conjunction" }).format(issueAgain)}</AlertTitle>
          <AlertDescription>
            Si la venta todavía no tiene otro comprobante,{" "}
            {/* The last one that was issued may be the one just closed. */}
            <Link href="/sales/new" onClick={() => (issued && seen ? startAnother() : undefined)}>
              emítelo ahora
            </Link>
            , para que el stock y la deuda queden al día.
          </AlertDescription>
        </Alert>
      ) : null}
      {closingGuide ? <CloseGuideDialog guide={closingGuide} onClose={() => setClosingGuide(null)} /> : null}
      {closing ? (
        <CloseDocumentDialog
          document={closing}
          name={formatNumber(closing)}
          onClose={() => setClosing(null)}
          onClosed={(again) => {
            const name = allBranches ? `${formatNumber(closing)} (${closing.branchName})` : formatNumber(closing);
            if (again) setIssueAgain((names) => [...names, name]);
          }}
        />
      ) : null}
      <DataList
        queryKey={["sunat-attention", branchId ?? "all"]}
        fetchPage={fetchPage}
        columns={columns}
        rowKey={({ id }) => id}
        exportName="comprobantes por revisar"
        empty={{
          title:
            sending === "on"
              ? here && countAll(here) === 0
                ? "Todo está en orden"
                : "Los comprobantes están en orden"
              : "Todavía no hay comprobantes demorados",
          description: "Aquí verás los comprobantes que SUNAT rechace, los demorados y los que estén por vencer.",
        }}
      />
    </>
  );
}

function PausedForOthers({ title, meanwhile }: { title: string; meanwhile: string }) {
  return (
    <Alert variant="destructive" className="mb-6">
      <TriangleAlertIcon />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>Avisa al dueño del negocio para que lo reanude. {meanwhile}</AlertDescription>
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
