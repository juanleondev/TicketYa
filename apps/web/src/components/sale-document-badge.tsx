import type { SaleDocument } from "@ticketya/shared";
import { Badge } from "@/components/ui/badge";

const STATES: Record<SaleDocument["state"], { label: string; variant: "secondary" | "outline" | "destructive" }> = {
  pending: { label: "Pendiente", variant: "outline" },
  in_review: { label: "Por revisar", variant: "destructive" },
  accepted: { label: "Aceptada", variant: "secondary" },
  rejected: { label: "Rechazada", variant: "destructive" },
  voided: { label: "Anulada", variant: "outline" },
  cancelled: { label: "Cancelada", variant: "outline" },
};

export function DocumentStateBadge({ state }: { state: SaleDocument["state"] }) {
  const { label, variant } = STATES[state];
  return <Badge variant={variant}>{label}</Badge>;
}
