import type { DocumentSending } from "@ticketya/erp-api/schemas/sunat-sending";
import { formatLimaDateTime } from "@ticketya/shared";
import { describeIssues } from "@/lib/sunat-attention";

type Attempt = DocumentSending["attempts"][number];

/** Each call to SUNAT and what it answered, oldest first. */
export function SendingAttempts({
  label,
  attempts,
  empty,
  explain,
}: {
  label: string;
  attempts: Attempt[];
  /** What to say without any. */
  empty: string;
  explain: (attempt: Attempt) => { action: string; result: string };
}) {
  if (attempts.length === 0) return <p className="text-muted-foreground">{empty}</p>;
  return (
    <ol aria-label={label} className="grid gap-3">
      {attempts.map((attempt) => {
        const { action, result } = explain(attempt);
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
  );
}
