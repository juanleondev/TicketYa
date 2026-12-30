import { formatQuantity, isNegative } from "@/lib/stock";
import { cn } from "@/lib/utils";

/** What is left of a product: in red below zero. */
export function Quantity({ value, className }: { value: string; className?: string }) {
  return (
    <span className={cn("tabular-nums", isNegative(value) && "font-medium text-destructive", className)}>
      {formatQuantity(value)}
    </span>
  );
}
