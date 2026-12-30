import type { SunatAttentionResponse } from "@ticketya/erp-api/schemas/sunat-attention";
import Link from "next/link";
import { useWorkspace } from "@/components/shell/workspace";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/dates";
import { documentNumber } from "@/lib/document-status";
import { canRetryGuide, countGuides, describeGuide, isGuideWaiting } from "@/lib/guide-sending";
import { describeDeadline, describeIssues } from "@/lib/sunat-attention";
import { CloseGuideButton, type GuideToClose } from "./close-guide";
import { RetrySending } from "./retry-sending";

/** The guides that SUNAT has not accepted, above the documents: their goods are waiting. */
export function AttentionGuides({
  guides: { first, total, sending },
  mayRetry,
  onClose,
  branchName,
}: {
  guides: SunatAttentionResponse["guides"];
  mayRetry: boolean;
  /** Opens the form to close one. Only for the owner. */
  onClose: ((guide: GuideToClose) => void) | null;
  /** Only when the guides of several branches are together. */
  branchName?: (id: string) => string;
}) {
  const { session } = useWorkspace();
  return (
    <section aria-labelledby="guides" className="mb-6 rounded-xl border bg-card p-4 md:p-6">
      <h2 id="guides" className="font-semibold text-lg">
        {countGuides(total)} por revisar
      </h2>
      <p className="text-muted-foreground text-sm">
        Los productos no pueden salir con una guía que SUNAT no aceptó.
        {sending === "not_ready" ? (
          <>
            {" "}
            La conexión para enviar guías no está lista.{" "}
            {session.roles.includes("owner") ? (
              <Link href="/settings/sunat" className="font-medium text-primary underline underline-offset-4">
                Revisa tus credenciales de guías
              </Link>
            ) : (
              "Avisa al dueño del negocio."
            )}
          </>
        ) : null}
      </p>
      <ul className="mt-2 divide-y">
        {first.map((row) => {
          const { title, help } = describeGuide(row, sending, { mayRetry, mayClose: onClose !== null });
          const name = documentNumber(row);
          return (
            <li key={row.id} className="grid gap-1 py-3 text-sm">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Link
                  href={`/despatch-guides/${row.id}`}
                  className="py-1 font-medium text-primary tabular-nums underline-offset-4 hover:underline"
                >
                  Guía {name}
                </Link>
                <span className="text-muted-foreground">
                  {formatDate(row.issueDate)} · {row.recipientName}
                  {branchName ? ` · ${branchName(row.branchId)}` : null}
                </span>
                {isGuideWaiting(row.status) ? (
                  <Badge variant="secondary">{describeDeadline({ status: "pending", lastDay: row.lastDay })}</Badge>
                ) : null}
              </div>
              <span className="font-medium">{title}</span>
              {row.issues.length > 0 ? <span>{describeIssues(row.issues)}</span> : null}
              <span className="text-muted-foreground">{help}</span>
              {mayRetry && canRetryGuide(row, sending) ? <RetrySending id={row.id} name={name} what="guide" /> : null}
              {onClose ? <CloseGuideButton guide={{ ...row, name }} onClick={onClose} /> : null}
            </li>
          );
        })}
      </ul>
      {total > first.length ? (
        <p className="mt-2 text-muted-foreground text-sm">Aquí ves las {first.length} más recientes.</p>
      ) : null}
    </section>
  );
}
