import type { Party } from "@ticketya/erp-api/schemas/parties";
import { formatTaxStatus, hasTaxProblem } from "@/lib/parties";
import { cn } from "@/lib/utils";

/** What SUNAT said about the RUC the last time it was asked. */
export function TaxStatus({ party }: { party: Pick<Party, "taxStatus" | "taxCondition"> }) {
  const status = formatTaxStatus(party);
  if (!status) return <span className="text-muted-foreground">Sin consultar</span>;
  return (
    <span
      className={cn(
        "inline-flex rounded-full px-2 py-0.5 font-medium text-xs",
        hasTaxProblem(party) ? "bg-warning/15 text-warning" : "bg-success/10 text-success",
      )}
    >
      {status}
    </span>
  );
}
