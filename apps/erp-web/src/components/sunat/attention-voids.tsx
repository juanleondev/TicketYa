import type { AttentionVoid } from "@ticketya/erp-api/schemas/sunat-attention";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/dates";
import { countVoids, describeDeadline, describeIssues, describeVoid, TYPES } from "@/lib/sunat-attention";

/** The voids that SUNAT did not take, above the documents. */
export function AttentionVoids({ voids, total }: { voids: AttentionVoid[]; total: number }) {
  return (
    <section aria-labelledby="voids" className="mb-6 rounded-xl border bg-card p-4 md:p-6">
      <h2 id="voids" className="font-semibold text-lg">
        {countVoids(total)} por revisar
      </h2>
      <ul className="mt-2 divide-y">
        {voids.map((row) => {
          const { title, help } = describeVoid(row);
          const over = row.status === "refused" || row.status === "late";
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
                </span>
                {over ? null : <Badge variant="secondary">{describeDeadline(row)}</Badge>}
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
