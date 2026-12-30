"use client";

import { InboxIcon } from "lucide-react";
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
