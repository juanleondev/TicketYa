import { useMutation } from "@tanstack/react-query";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { apiErrorMessage, parseResponse } from "@/lib/api";
import { useRefreshSending, waitForAnswer } from "./use-attention";

const LABELS = {
  document: (name: string) => `Enviar ${name} otra vez`,
  void: (name: string) => `Intentar ahora la anulación de ${name}`,
  guide: (name: string) => `Intentar ahora la guía ${name}`,
};

/**
 * Sends a document or a guide to SUNAT now, with the same number, or goes on with the void of a document. Only where
 * `canRetry` or `canRetryGuide`, or where the void is waiting.
 */
export function RetrySending({
  id,
  name,
  what = "document",
}: {
  id: string;
  name: string;
  what?: "document" | "void" | "guide";
}) {
  const { api } = useWorkspace();
  const refresh = useRefreshSending();
  const retry = useMutation({
    mutationFn: async () => {
      const document = what === "guide" ? api["despatch-guides"][":id"] : api["sales-documents"][":id"];
      const sent = what === "void" ? api["sales-documents"][":id"].void : document;
      await parseResponse(sent.sending.retry.$post({ param: { id } }));
      await waitForAnswer();
    },
    onSettled: refresh,
  });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="outline"
        className="h-11 lg:h-8"
        aria-label={LABELS[what](name)}
        disabled={retry.isPending}
        onClick={() => retry.mutate()}
      >
        {retry.isPending ? "Enviando…" : what === "document" ? "Enviar otra vez" : "Intentar ahora"}
      </Button>
      {retry.error ? (
        <span role="alert" className="text-destructive">
          {apiErrorMessage(retry.error)}
        </span>
      ) : null}
    </div>
  );
}
