import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { DespatchGuide } from "@ticketya/erp-api/schemas/despatch-guides";
import type { DocumentSending } from "@ticketya/erp-api/schemas/sunat-sending";
import { branchScope } from "@ticketya/erp-api/session";
import { formatLimaDateTime } from "@ticketya/shared";
import { useEffect, useState } from "react";
import { ErrorState } from "@/components/common";
import { Section } from "@/components/form/fields";
import { FIRST_SEND_MS } from "@/components/sales/document-sending";
import { SendingAttempts } from "@/components/sales/sending-attempts";
import { useWorkspace } from "@/components/shell/workspace";
import { CloseGuideButton, CloseGuideDialog, type GuideToClose } from "@/components/sunat/close-guide";
import { DownloadFile } from "@/components/sunat/download-file";
import { RetrySending } from "@/components/sunat/retry-sending";
import { DOCUMENT_SENDING_KEY, useAttention } from "@/components/sunat/use-attention";
import { Skeleton } from "@/components/ui/skeleton";
import { parseResponse } from "@/lib/api";
import { isInvoiced } from "@/lib/close-guide";
import { canIssueGuides } from "@/lib/despatch-guides";
import { type DocumentStatus, documentNumber, isMoving } from "@/lib/document-status";
import {
  canRetryGuide,
  describeGuide,
  describeGuideAttempt,
  isGuideWaiting,
  isUnsettledGuide,
} from "@/lib/guide-sending";
import { describeDeadline } from "@/lib/sunat-attention";

/** What happened with SUNAT, and the files of a guide. For everyone: whoever hands over the goods has to know. */
export function GuideSending({ guide }: { guide: DespatchGuide }) {
  const { api } = useWorkspace();
  const queryClient = useQueryClient();
  const { id, status } = guide;
  const query = useQuery({
    // The guide is read again until its state changes, and this follows.
    queryKey: [...DOCUMENT_SENDING_KEY, id, status],
    queryFn: async () => (await parseResponse(api["despatch-guides"][":id"].sending.$get({ param: { id } }))).sending,
    placeholderData: (before) => before,
    refetchInterval: ({ state }) =>
      isMoving((state.data?.status as DocumentStatus | undefined) ?? status) && state.dataUpdateCount < 20
        ? 10_000
        : false,
  });
  // The guide may have stopped being read again, and this knows more.
  const newer = query.data && !query.isPlaceholderData && query.data.status !== status ? query.data.status : null;
  useEffect(() => {
    if (newer) queryClient.invalidateQueries({ queryKey: ["despatch-guide", id.toLowerCase()] });
  }, [newer, id, queryClient]);
  return (
    <Section title="Envío a SUNAT">
      {query.data ? (
        <History guide={guide} sending={query.data} />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={query.refetch} />
      ) : (
        <Skeleton className="h-24 w-full" role="status" aria-label="Cargando" />
      )}
    </Section>
  );
}

function History({ guide, sending }: { guide: DespatchGuide; sending: DocumentSending }) {
  const { api, session } = useWorkspace();
  const { write } = branchScope(session);
  const mayWrite = write === "all" || write.includes(guide.branchId);
  const mayRetry = mayWrite && canIssueGuides(session.roles);
  const mayClose = mayWrite && session.roles.includes("owner");
  // Without its answer nobody knows if anything leaves for SUNAT, so nothing is promised.
  const attention = useAttention(guide.branchId).data?.guides.sending;
  const state = sending.paused ? "paused" : attention;
  const { attempts, files, lastDay, nextTryAt, status } = sending;
  const unsettled = isUnsettledGuide(status) ? status : null;
  const waiting = unsettled !== null && isGuideWaiting(unsettled);
  // While it is being sent, `nextTryAt` is only until when that may take.
  const busy = status === "sending" && nextTryAt !== null && Date.parse(nextTryAt) > Date.now();
  const justIssued =
    waiting &&
    Date.now() - Date.parse(guide.issuedAt) < FIRST_SEND_MS &&
    !attempts.some(({ outcome }) => outcome !== null);
  const firstSend = justIssued && state === "on";
  const invoiced = status === "accepted" && isInvoiced(guide.lines);
  const [closing, setClosing] = useState<GuideToClose | null>(null);
  const open = unsettled && state && !busy && !firstSend ? { status: unsettled, state } : null;
  const situation = open
    ? describeGuide({ status: open.status, lastDay, movesStock: guide.movesStock }, open.state, { mayRetry, mayClose })
    : null;
  const deadline = waiting ? describeDeadline({ status: "pending", lastDay }) : null;
  const param = { id: guide.id };
  return (
    <div className="grid gap-4 text-sm">
      {situation ? (
        <div>
          <p className="font-medium">{situation.title}</p>
          <p className="text-muted-foreground">{situation.help}</p>
        </div>
      ) : null}
      {deadline ? (
        <p className="text-muted-foreground">
          Plazo de envío: {deadline.toLowerCase()}.
          {nextTryAt && state === "on" && !busy ? ` Próximo intento: ${formatLimaDateTime(nextTryAt)}.` : null}
        </p>
      ) : null}
      {mayClose && invoiced ? (
        <p className="text-muted-foreground">Para anularla, primero anula la factura o boleta que la cobra.</p>
      ) : null}
      {closing ? <CloseGuideDialog guide={closing} onClose={() => setClosing(null)} /> : null}
      <SendingAttempts
        label="Historial de envíos"
        attempts={attempts}
        empty={waiting ? "Todavía no se envía." : "No se envió a SUNAT."}
        explain={describeGuideAttempt}
      />
      <div className="flex flex-wrap items-start gap-2">
        {files.xml ? (
          <DownloadFile
            label="Descargar XML"
            name={`${documentNumber(guide)}.xml`}
            read={() => api["despatch-guides"][":id"].sending.xml.$get({ param })}
          />
        ) : null}
        {files.cdr ? (
          <DownloadFile
            label="Descargar CDR"
            name={`${documentNumber(guide)}.zip`}
            read={() => api["despatch-guides"][":id"].sending.cdr.$get({ param })}
          />
        ) : null}
        {mayRetry && open && canRetryGuide({ status: open.status, lastDay }, open.state) ? (
          <RetrySending id={guide.id} name={documentNumber(guide)} what="guide" />
        ) : null}
        {mayClose && !busy && !justIssued && !invoiced ? (
          <CloseGuideButton
            guide={{
              id: guide.id,
              name: documentNumber(guide),
              status: status as DocumentStatus,
              lastDay,
              movesStock: guide.movesStock,
            }}
            onClick={setClosing}
          />
        ) : null}
      </div>
    </div>
  );
}
