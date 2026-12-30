"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { formatLimaDateTime } from "@ticketya/shared";
import { TriangleAlertIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ErrorState } from "@/components/common";
import { useWorkspace } from "@/components/shell/workspace";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { apiErrorMessage, parseResponse } from "@/lib/api";
import { SENDING_KEY, useRefreshSending, waitForAnswer } from "./use-attention";

const SETTINGS_PATH = "/settings/sunat";

/** For the owner: why nothing is being sent to SUNAT, and the button to go on. Nothing for others, or while it works. */
export function SendingPause() {
  const { api, company, session } = useWorkspace();
  const pathname = usePathname();
  const refresh = useRefreshSending();
  const sending = useQuery({
    queryKey: SENDING_KEY,
    // Whoever comes from the notice must find it.
    refetchOnMount: "always",
    enabled: company !== null && session.roles.includes("owner"),
    queryFn: async () => (await parseResponse(api["sunat-sending"].$get())).sending,
  });
  const resume = useMutation({
    mutationFn: async () => {
      await parseResponse(api["sunat-sending"].resume.$post());
      // If SUNAT still refuses the login, the first document pauses it again.
      await waitForAnswer();
    },
    // Also if it fails: someone else may have resumed it.
    onSettled: refresh,
  });
  if (sending.isError && !sending.data) return <ErrorState error={sending.error} onRetry={() => sending.refetch()} />;
  const pause = sending.data?.pause;
  if (!pause) return null;
  return (
    <Alert variant="destructive" className="mb-6">
      <TriangleAlertIcon />
      <AlertTitle>El envío a SUNAT está en pausa</AlertTitle>
      <AlertDescription className="grid">
        <p>
          SUNAT no acepta tu certificado o tu usuario SOL desde el {formatLimaDateTime(pause.since)}. Puedes seguir
          vendiendo: los comprobantes se guardan y se enviarán cuando lo reanudes.
        </p>
        {pause.issues.map(({ code, message }) => (
          <p key={`${code} ${message}`}>
            Respuesta de SUNAT: {message} (código {code})
          </p>
        ))}
        <p>Primero corrige el certificado o el usuario SOL. Si no, se volverá a pausar.</p>
        <div className="flex flex-wrap items-center gap-3">
          <Button size="lg" className="h-11 lg:h-9" disabled={resume.isPending} onClick={() => resume.mutate()}>
            {resume.isPending ? "Reanudando…" : "Reanudar envío"}
          </Button>
          {pathname === SETTINGS_PATH ? null : <Link href={SETTINGS_PATH}>Ver conexión con SUNAT</Link>}
        </div>
        {resume.isSuccess && !sending.isFetching && !sending.isError ? (
          <p role="alert" className="mt-2">
            Se volvió a pausar: SUNAT sigue sin aceptar tu certificado o tu usuario SOL.
          </p>
        ) : null}
        {resume.error ? <p role="alert">{apiErrorMessage(resume.error)}</p> : null}
      </AlertDescription>
    </Alert>
  );
}
