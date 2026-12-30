import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

/** A row of a short list, with its actions. `inactive`: why it cannot be used. */
export function Row({
  inactive,
  actions,
  children,
}: {
  inactive?: string | null;
  actions: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 text-sm">
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {children}
        {inactive ? <Badge variant="outline">{inactive}</Badge> : null}
      </span>
      {actions ? <span className="flex flex-wrap gap-1">{actions}</span> : null}
    </li>
  );
}

/** Its name says which row it is for, since the same words repeat in all of them. */
export function RowButton({ name, children, onClick }: { name: string; children: string; onClick: () => void }) {
  return (
    <Button variant="ghost" size="lg" aria-label={`${children} ${name}`} onClick={onClick}>
      {children}
    </Button>
  );
}
