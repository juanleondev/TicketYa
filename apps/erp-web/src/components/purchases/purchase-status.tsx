import type { PurchaseSummary } from "@ticketya/erp-api/schemas/purchases";
import { Badge } from "@/components/ui/badge";
import { STATUSES } from "@/lib/purchases";

const VARIANTS = { registered: "secondary", draft: "outline", void: "destructive" } as const;

export const PurchaseStatus = ({ status }: Pick<PurchaseSummary, "status">) => (
  <Badge variant={VARIANTS[status]}>{STATUSES[status]}</Badge>
);
