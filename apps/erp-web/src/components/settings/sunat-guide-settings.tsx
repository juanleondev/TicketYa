import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import { ErrorState } from "@/components/common";
import { FormDialog, Section, TextField } from "@/components/form/fields";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { apiErrorStatus, parseResponse } from "@/lib/api";
import { text } from "@/lib/forms";

const QUERY_KEY = ["sunat-guide-account"];

const PROBLEMS = {
  ruc_changed: "Cambiaste el RUC de tu empresa. Registra las credenciales del RUC nuevo.",
  unreadable: "No se pueden leer las credenciales que guardaste. Regístralas otra vez.",
};

/**
 * SUNAT receives guides in another service, which asks for these besides the SOL user. `onlySaved`: shows
 * nothing until there are some.
 */
export function SunatGuideSettings({ onlySaved = false }: { onlySaved?: boolean }) {
  const { api } = useWorkspace();
  const [open, setOpen] = useState<"save" | "remove" | null>(null);
  const account = useQuery({
    queryKey: QUERY_KEY,
    queryFn: async () => {
      try {
        return (await parseResponse(api["sunat-guide-account"].$get())).sunatGuideAccount;
      } catch (error) {
        if (apiErrorStatus(error) === 404) return null;
        throw error;
      }
    },
  });
  if (account.data === undefined) {
    if (account.isError) return <ErrorState error={account.error} onRetry={() => account.refetch()} />;
    return <Skeleton className="h-36 w-full" />;
  }

  const saved = account.data;
  if (onlySaved && !saved && !open) return null;
  return (
    <>
      <Section
        title="Credenciales de guías"
        description="Solo para enviar guías de remisión. La clave no se vuelve a mostrar."
        actions={
          <div className="flex flex-wrap gap-2">
            {saved ? (
              <Button variant="ghost" size="lg" className="h-11 lg:h-9" onClick={() => setOpen("remove")}>
                Eliminar credenciales
              </Button>
            ) : null}
            <Button variant="outline" size="lg" className="h-11 lg:h-9" onClick={() => setOpen("save")}>
              {saved ? "Cambiar credenciales" : "Registrar credenciales"}
            </Button>
          </div>
        }
      >
        {saved ? (
          <p className="break-all font-medium text-sm">{saved.clientId}</p>
        ) : (
          <p className="text-muted-foreground text-sm">Todavía no las registras.</p>
        )}
        {saved?.problem ? (
          <p className="mt-3 flex gap-2 text-sm text-warning">
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
            {PROBLEMS[saved.problem]}
          </p>
        ) : null}
      </Section>
      {open === "save" ? <SaveDialog onClose={() => setOpen(null)} /> : null}
      {open === "remove" ? <RemoveDialog onClose={() => setOpen(null)} /> : null}
    </>
  );
}

function SaveDialog({ onClose }: { onClose: () => void }) {
  const { api } = useWorkspace();
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: (data: FormData) =>
      parseResponse(
        api["sunat-guide-account"].$put({
          json: { clientId: text(data, "clientId"), clientSecret: text(data, "clientSecret") },
        }),
      ),
    // What was sent has the secret: forget it as soon as the dialog closes.
    gcTime: 0,
    // It may be saved, with only the answer lost.
    onError: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
    onSuccess: ({ sunatGuideAccount }) => {
      queryClient.setQueryData(QUERY_KEY, sunatGuideAccount);
      onClose();
    },
  });
  return (
    <FormDialog
      title="Credenciales de guías"
      description="Créalas en SUNAT con tu Clave SOL, en “Credenciales de API SUNAT”."
      submitLabel="Guardar"
      pending={save.isPending}
      error={save.error}
      onClose={onClose}
      onSubmit={(data) => save.mutate(data)}
    >
      <TextField
        name="clientId"
        label="ID"
        hint="SUNAT lo llama client_id."
        required
        pattern="\s*[A-Za-z0-9\-]{8,100}\s*"
        title="De 8 a 100 letras, números o guiones."
        autoCapitalize="none"
        spellCheck={false}
      />
      <TextField
        name="clientSecret"
        label="Clave"
        hint="SUNAT la llama client_secret."
        type="password"
        // The browser must not fill in the one the user enters TicketYa with.
        autoComplete="new-password"
        maxLength={200}
        required
      />
    </FormDialog>
  );
}

function RemoveDialog({ onClose }: { onClose: () => void }) {
  const { api } = useWorkspace();
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () => parseResponse(api["sunat-guide-account"].$delete()),
    // Someone else may have deleted them.
    onError: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
    onSuccess: () => {
      queryClient.setQueryData(QUERY_KEY, null);
      onClose();
    },
  });
  return (
    <FormDialog
      title="Eliminar credenciales de guías"
      description="No podrás enviar guías de remisión a SUNAT hasta que registres otras."
      submitLabel="Eliminar"
      destructive
      pending={remove.isPending}
      error={remove.error}
      onClose={onClose}
      onSubmit={() => remove.mutate()}
    />
  );
}
