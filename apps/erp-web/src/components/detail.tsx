import { TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

/** Something about what the page shows that must not be missed. */
export function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Alert className="border-warning/40 bg-warning/10">
      <TriangleAlertIcon className="text-warning!" />
      <AlertTitle className="text-warning">{title}</AlertTitle>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

/** A block of data of the page of a customer, a purchase... Its children are `Item`. */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border bg-card p-4 shadow-sm">
      <h2 className="font-medium">{title}</h2>
      <dl className="mt-3 grid gap-3 text-sm">{children}</dl>
    </section>
  );
}

export function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="wrap-anywhere">{children || "—"}</dd>
    </div>
  );
}
