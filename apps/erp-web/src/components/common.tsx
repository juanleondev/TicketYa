"use client";

import { ArrowLeftIcon, InboxIcon, TriangleAlertIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { apiErrorMessage } from "@/lib/api";

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 className="font-semibold text-2xl">{title}</h1>
        {description ? <p className="mt-1 text-muted-foreground text-sm">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed bg-card px-4 py-12 text-center">
      <span className="mb-1 flex size-12 items-center justify-center rounded-full bg-secondary text-primary">
        <InboxIcon className="size-6" aria-hidden="true" />
      </span>
      <p className="font-medium">{title}</p>
      {description ? <p className="max-w-sm text-muted-foreground text-sm">{description}</p> : null}
      {action}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return <Failure title="No se pudo cargar la información" message={apiErrorMessage(error)} onRetry={onRetry} />;
}

/** For error boundaries: a bug of ours, so nothing about the connection. */
export function CrashState({ onRetry }: { onRetry: () => void }) {
  return (
    <Failure
      title="Esta pantalla falló"
      message="Es un error nuestro. Inténtalo de nuevo y, si continúa, avísanos."
      onRetry={onRetry}
    />
  );
}

function Failure({ title, message, onRetry }: { title: string; message: string; onRetry?: () => void }) {
  return (
    <Alert variant="destructive">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p>{message}</p>
        {onRetry ? (
          <Button variant="outline" size="sm" className="mt-2" onClick={onRetry}>
            Reintentar
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}

/** A section of the menu whose screens are still being built. */
export function ComingSoon({ title, description }: { title: string; description: string }) {
  return (
    <>
      <PageHeader title={title} description={description} />
      <EmptyState title="Todavía no está disponible" description="Estamos construyendo esta sección." />
    </>
  );
}

/** To the list a page belongs to. */
export function BackLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="mb-3 inline-flex items-center gap-1 text-muted-foreground text-sm underline-offset-4 hover:text-foreground hover:underline"
    >
      <ArrowLeftIcon className="size-4" aria-hidden /> {children}
    </Link>
  );
}

export function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Alert className="border-warning/40 bg-warning/10">
      <TriangleAlertIcon className="text-warning!" />
      <AlertTitle className="text-warning">{title}</AlertTitle>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

/** A titled block of `Item`s, in the page of a customer, a product… */
export function ItemSection({ title, children }: { title: string; children: ReactNode }) {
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
