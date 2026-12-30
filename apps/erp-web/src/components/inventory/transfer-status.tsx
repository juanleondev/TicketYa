import type { Transfer } from "@ticketya/erp-api/schemas/stock-transfers";
import { Badge } from "@/components/ui/badge";
import { describeStatus } from "@/lib/transfers";

export function TransferStatus({ transfer }: { transfer: Transfer }) {
  const color = {
    sent: "bg-warning/15 text-warning",
    received: transfer.hasDifferences ? "bg-warning/15 text-warning" : "bg-success/10 text-success",
    cancelled: "bg-muted text-muted-foreground",
  }[transfer.status];
  return <Badge className={color}>{describeStatus(transfer)}</Badge>;
}
