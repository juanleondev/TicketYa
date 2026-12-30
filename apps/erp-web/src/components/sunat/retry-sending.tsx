import { useMutation } from "@tanstack/react-query";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { apiErrorMessage, parseResponse } from "@/lib/api";
import { useRefreshSending, waitForAnswer } from "./use-attention";

/**
 * Sends a document to SUNAT now, with the same number, or goes on with its void. Only where `canRetry`, or where the
 * void is waiting.
 */
export function RetrySending({
  id,
  name,
  what = "document",
}: {
  id: string;
  name: string;
  what?: "document" | "void";
}) {
  const { api } = useWorkspace();
  const refresh = useRefreshSending();
  const retry = useMutation({
    mutationFn: async () => {
      const document = api["sales-documents"][":id"];
      await parseResponse((what === "void" ? document.void : document).sending.retry.$post({ param: { id } }));
      await waitForAnswer();
    },
    onSettled: refresh,
  });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="outline"
        className="h-11 lg:h-8"
        aria-label={what === "void" ? `Intentar ahora la anulación de ${name}` : `Enviar ${name} otra vez`}
        disabled={retry.isPending}
        onClick={() => retry.mutate()}
      >
        {retry.isPending ? "Enviando…" : what === "void" ? "Intentar ahora" : "Enviar otra vez"}
      </Button>
      {retry.error ? (
        <span role="alert" className="text-destructive">
          {apiErrorMessage(retry.error)}
        </span>
      ) : null}
    </div>
  );
}
