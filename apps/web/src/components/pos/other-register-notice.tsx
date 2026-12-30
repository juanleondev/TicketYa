"use client";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { useOtherRegisterUnsent } from "@/lib/pos/hooks";
import { describeUnsent, unsentTotal } from "@/lib/pos/unsent";

/** What another register left in this browser: it is safe here, and how to send it. */
export function OtherRegisterNotice({ className }: { className?: string }) {
  const unsent = useOtherRegisterUnsent();
  if (!unsent || unsentTotal(unsent) === 0) return null;
  return (
    <Alert className={className}>
      <AlertTitle>
        Por enviar: {describeUnsent(unsent)} de otra caja{unsent.series.length > 0 && ` (${unsent.series.join(", ")})`}
      </AlertTitle>
      <AlertDescription>
        Queda guardado en este equipo y se enviará cuando un administrador vuelva a activar esa caja aquí. Hasta
        entonces, no vendas con esa caja en otro equipo.
      </AlertDescription>
    </Alert>
  );
}
