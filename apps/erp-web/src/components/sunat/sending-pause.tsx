"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatLimaDateTime } from "@ticketya/shared";
import { TriangleAlertIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ErrorState } from "@/components/common";
import { useWorkspace } from "@/components/shell/workspace";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { apiErrorMessage, parseResponse } from "@/lib/api";
import { ATTENTION_KEY } from "./use-attention";

const QUERY_KEY = ["sunat-sending"];
const SETTINGS_PATH = "/settings/sunat";

/** For the owner: why nothing is being sent to SUNAT, and the button to go on. Nothing while it works. */
export function SendingPause() {
  const { api, company } = useWorkspace();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const sending = useQuery({
    queryKey: QUERY_KEY,
    enabled: company !== null,
    queryFn: async () => (await parseResponse(api["sunat-sending"].$get())).sending,
  });
  const resume = useMutation({
    mutationFn: () => parseResponse(api["sunat-sending"].resume.$post()),
    onSuccess: ({ sending: latest }) => queryClient.setQueryData(QUERY_KEY, latest),
    // Someone else may have resumed it.
    onError: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ATTENTION_KEY });
      queryClient.invalidateQueries({ queryKey: ["list"] });
    },
  });
  if (sending.isError && !sending.data) return <ErrorState error={sending.error} onRetry={() => sending.refetch()} />;
  const pause = sending.data?.pause;
  if (!pause) return null;
  return (
    <Alert variant="destructive" className="mb-6">
      <TriangleAlertIcon />
      <AlertTitle>El envío a SUNAT está en pausa</AlertTitle>
      <AlertDescription className="grid gap-2">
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
        {resume.error ? <p role="alert">{apiErrorMessage(resume.error)}</p> : null}
      </AlertDescription>
    </Alert>
  );
}
