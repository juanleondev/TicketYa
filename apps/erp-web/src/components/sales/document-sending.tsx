import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SalesDocument } from "@ticketya/erp-api/schemas/sales-documents";
import type { DocumentSending as Sending } from "@ticketya/erp-api/schemas/sunat-sending";
import { branchScope } from "@ticketya/erp-api/session";
import { formatLimaDateTime, toLimaDateString } from "@ticketya/shared";
import { DownloadIcon } from "lucide-react";
import { useEffect } from "react";
import { ErrorState } from "@/components/common";
import { Section } from "@/components/form/fields";
import { useWorkspace } from "@/components/shell/workspace";
import { RetrySending } from "@/components/sunat/retry-sending";
import { DOCUMENT_SENDING_KEY, useAttention } from "@/components/sunat/use-attention";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { apiErrorMessage, parseResponse } from "@/lib/api";
import { type DocumentStatus, documentNumber, isMoving } from "@/lib/document-status";
import { saveFile } from "@/lib/save-file";
import { canRetry, describeAttempt, describeDeadline, describeIssues, describeSituation } from "@/lib/sunat-attention";

const UNSETTLED = ["pending", "sending", "processing", "unknown", "needs_fix", "conflict", "rejected"] as const;
/** A first send is answered well before. After it, something is wrong and there is something to say. */
const FIRST_SEND_MS = 5 * 60_000;
type Unsettled = (typeof UNSETTLED)[number];
const isUnsettled = (status: string): status is Unsettled => UNSETTLED.some((one) => one === status);

const statusOf = ({ status }: Sending) => status as DocumentStatus;

/** What happened with SUNAT, and the files of a document. Not for the warehouse: the API refuses it. */
export function DocumentSending({ document }: { document: SalesDocument }) {
  const { api, session } = useWorkspace();
  const sells = session.roles.some((role) => role === "owner" || role === "sales");
  const { write } = branchScope(session);
  const mayRetry = sells && (write === "all" || write.includes(document.branchId));
  const mayRead = sells || session.roles.includes("accountant");
  const { id, status } = document;
  const queryClient = useQueryClient();
  const query = useQuery({
    // The document is read again until its state changes, and this follows.
    queryKey: [...DOCUMENT_SENDING_KEY, id, status],
    queryFn: async () => (await parseResponse(api["sales-documents"][":id"].sending.$get({ param: { id } }))).sending,
    enabled: mayRead,
    placeholderData: (before) => before,
    refetchInterval: ({ state }) =>
      isMoving(state.data ? statusOf(state.data) : status) && state.dataUpdateCount < 20 ? 10_000 : false,
  });
  // The document may have stopped being read again, and this knows more.
  const newer = query.data && !query.isPlaceholderData && query.data.status !== status ? query.data.status : null;
  useEffect(() => {
    if (newer) queryClient.invalidateQueries({ queryKey: ["sales-document", id] });
  }, [newer, id, queryClient]);
  if (!mayRead) return null;
  return (
    <Section title="Envío a SUNAT">
      {query.data ? (
        <History document={document} sending={query.data} mayRetry={mayRetry} />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={query.refetch} />
      ) : (
        <Skeleton className="h-24 w-full" role="status" aria-label="Cargando" />
      )}
    </Section>
  );
}

function History({ document, sending, mayRetry }: { document: SalesDocument; sending: Sending; mayRetry: boolean }) {
  // Without its answer nobody knows if anything leaves for SUNAT, so nothing is promised.
  const attention = useAttention(document.branchId).data?.sending;
  const state = sending.paused ? "paused" : attention;
  const status = statusOf(sending);
  const { attempts, files, lastDay, nextTryAt } = sending;
  const reason = lastDay < toLimaDateString(new Date()) ? "late" : "delayed";
  // While it is being sent, `nextTryAt` is only until when that may take.
  const busy = status === "sending" && nextTryAt !== null && Date.parse(nextTryAt) > Date.now();
  const firstSend =
    state === "on" &&
    reason !== "late" &&
    Date.now() - Date.parse(document.issuedAt) < FIRST_SEND_MS &&
    !attempts.some(({ outcome }) => outcome !== null);
  const open = isUnsettled(status) && state && !busy && !firstSend ? { status, state } : null;
  const situation = open ? describeSituation({ status: open.status, reason }, open.state, mayRetry) : null;
  const deadline = isUnsettled(status) ? describeDeadline({ status, lastDay }) : null;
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
      {attempts.length === 0 ? (
        <p className="text-muted-foreground">Todavía no se envía.</p>
      ) : (
        <ol aria-label="Historial de envíos" className="grid gap-3">
          {attempts.map((attempt) => {
            const { action, result } = describeAttempt(attempt, status);
            return (
              <li key={attempt.id} className="grid gap-0.5 border-l-2 pl-3">
                <span className="text-muted-foreground tabular-nums">
                  {action} · {formatLimaDateTime(attempt.at)}
                </span>
                <span className="font-medium">{result}</span>
                {attempt.issues.length > 0 ? <span>{describeIssues(attempt.issues)}</span> : null}
              </li>
            );
          })}
        </ol>
      )}
      <div className="flex flex-wrap items-start gap-2">
        {files.xml ? <Download id={document.id} kind="xml" label="Descargar XML" /> : null}
        {files.cdr ? <Download id={document.id} kind="cdr" label="Descargar CDR" /> : null}
        {mayRetry && open && canRetry({ status: open.status, reason }, open.state) ? (
          <RetrySending id={document.id} name={documentNumber(document)} />
        ) : null}
      </div>
    </div>
  );
}

function Download({ id, kind, label }: { id: string; kind: "xml" | "cdr"; label: string }) {
  const { api } = useWorkspace();
  const download = useMutation({
    mutationFn: async () => {
      const response = await api["sales-documents"][":id"].sending[kind].$get({ param: { id } });
      // Throws what the API says.
      if (!response.ok) await parseResponse(response);
      const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") ?? "")?.[1];
      saveFile(name ?? `${id}.${kind === "xml" ? "xml" : "zip"}`, await response.blob());
    },
  });
  return (
    <div className="grid gap-1">
      <Button variant="outline" className="h-11 lg:h-8" disabled={download.isPending} onClick={() => download.mutate()}>
        <DownloadIcon /> {label}
      </Button>
      {download.error ? (
        <p role="alert" className="text-destructive">
          {apiErrorMessage(download.error)}
        </p>
      ) : null}
    </div>
  );
}
