import type { LiveProduct } from "@ticketya/shared";
import { Building2 } from "lucide-react";
import { cn } from "@/lib/utils";

/** What the other branches of the same business have. Not to be mixed with other businesses. */
export function BranchStockList({ branches }: { branches: NonNullable<LiveProduct["otherBranches"]> }) {
  if (branches.length === 0) return null;
  return (
    <section aria-label="En tus otras sucursales" className="grid gap-2">
      <h3 className="flex items-center gap-2 font-medium text-base">
        <Building2 className="size-5 text-muted-foreground" aria-hidden />
        En tus otras sucursales
      </h3>
      <ul className="rounded-lg border px-3">
        {branches.map(({ name, stock }) => (
          <li key={name} className="flex items-center justify-between gap-3 border-b py-2.5 last:border-b-0">
            <span className="min-w-0 break-words">{name}</span>
            <span className={cn("shrink-0 tabular-nums", stock > 0 ? "font-semibold" : "text-muted-foreground")}>
              {stock > 0 ? `Stock ${stock.toLocaleString("es-PE")}` : "Sin stock"}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
