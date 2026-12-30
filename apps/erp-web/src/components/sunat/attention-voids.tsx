import type { AttentionVoid } from "@ticketya/erp-api/schemas/sunat-attention";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/dates";
import { countVoids, describeDeadline, describeIssues, describeVoid, type Sending, TYPES } from "@/lib/sunat-attention";

/** The voids that SUNAT did not take, above the documents. */
export function AttentionVoids({
  voids,
  total,
  sending,
  isOwner,
  branchName,
}: {
  voids: AttentionVoid[];
  total: number;
  sending: Sending;
  isOwner: boolean;
  /** Only when the voids of several branches are together. */
  branchName?: (id: string) => string;
}) {
  return (
    <section aria-labelledby="voids" className="mb-6 rounded-xl border bg-card p-4 md:p-6">
      <h2 id="voids" className="font-semibold text-lg">
        {countVoids(total)} por revisar
      </h2>
      <ul className="mt-2 divide-y">
        {voids.map((row) => {
          const { title, help } = describeVoid(row, sending, isOwner);
          // The day only counts for a notice that SUNAT does not have yet.
          const deadline = row.status === "pending" || row.status === "sending" || row.status === "needs_fix";
          return (
            <li key={row.documentId} className="grid gap-1 py-3 text-sm">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Link
                  href={`/sales/${row.documentId}`}
                  className="py-1 font-medium text-primary tabular-nums underline-offset-4 hover:underline"
                >
                  {TYPES[row.type]} {row.series}-{row.number}
                </Link>
                <span className="text-muted-foreground">
                  {formatDate(row.issueDate)} · {row.customerName ?? "Sin identificar"}
                  {branchName ? ` · ${branchName(row.branchId)}` : null}
                </span>
                {deadline ? <Badge variant="secondary">{describeDeadline(row)}</Badge> : null}
              </div>
              <span className="font-medium">{title}</span>
              {row.issues.length > 0 ? <span>{describeIssues(row.issues)}</span> : null}
              <span className="text-muted-foreground">{help}</span>
            </li>
          );
        })}
      </ul>
      {total > voids.length ? (
        <p className="mt-2 text-muted-foreground text-sm">Aquí ves las {voids.length} más antiguas.</p>
      ) : null}
    </section>
  );
}
