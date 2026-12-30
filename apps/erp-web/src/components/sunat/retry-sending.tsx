import { useMutation } from "@tanstack/react-query";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { apiErrorMessage, parseResponse } from "@/lib/api";
import { useRefreshSending, waitForAnswer } from "./use-attention";

/** Sends a document to SUNAT now, with the same number. Only where `canRetry`. */
export function RetrySending({ id, name }: { id: string; name: string }) {
  const { api } = useWorkspace();
  const refresh = useRefreshSending();
  const retry = useMutation({
    mutationFn: async () => {
      await parseResponse(api["sales-documents"][":id"].sending.retry.$post({ param: { id } }));
      await waitForAnswer();
    },
    onSettled: refresh,
  });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="outline"
        className="h-11 lg:h-8"
        aria-label={`Enviar ${name} otra vez`}
        disabled={retry.isPending}
        onClick={() => retry.mutate()}
      >
        {retry.isPending ? "Enviando…" : "Enviar otra vez"}
      </Button>
      {retry.error ? (
        <span role="alert" className="text-destructive">
          {apiErrorMessage(retry.error)}
        </span>
      ) : null}
    </div>
  );
}
