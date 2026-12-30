"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LOGO_MAX_BYTES, type LogoRequest } from "@ticketya/erp-api/schemas/company";
import { useRef, useState } from "react";
import { FormDialog, Section } from "@/components/form/fields";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { apiErrorMessage, apiErrorStatus, InputError, parseResponse } from "@/lib/api";

const BAD_FILE = "El archivo no es una imagen PNG o JPG válida.";

/** `data:image/png;base64,…` */
function readDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new InputError("No se pudo leer el archivo."));
    reader.readAsDataURL(blob);
  });
}

async function toLogo(file: File): Promise<LogoRequest> {
  const contentType = file.type;
  if (contentType !== "image/png" && contentType !== "image/jpeg") throw new InputError(BAD_FILE);
  if (file.size > LOGO_MAX_BYTES) throw new InputError("La imagen pesa más de 256 KB. Elige una más liviana.");
  return { contentType, data: (await readDataUrl(file)).split(",")[1] ?? "" };
}

function errorMessage(error: unknown): string {
  return apiErrorStatus(error) === 400 ? BAD_FILE : apiErrorMessage(error);
}

export function LogoSection({ logoId, canEdit }: { logoId: string | null; canEdit: boolean }) {
  const { api } = useWorkspace();
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [removing, setRemoving] = useState(false);

  // Through the API client, not as the address of the image: it belongs to the session of the screen.
  const logo = useQuery({
    queryKey: ["logo", logoId],
    enabled: logoId !== null,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async () => {
      const response = await api.company.logo.$get();
      if (!response.ok) await parseResponse(response);
      return readDataUrl(await response.blob());
    },
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["company"] });
  const upload = useMutation({
    mutationFn: async (file: File) => parseResponse(api.company.logo.$put({ json: await toLogo(file) })),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: () => parseResponse(api.company.logo.$delete()),
    // Someone else may have removed it.
    onError: () => {
      refresh();
    },
    onSuccess: async () => {
      await refresh();
      setRemoving(false);
    },
  });

  return (
    <Section title="Logo" description="Sale en tus comprobantes impresos. PNG o JPG, hasta 256 KB.">
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex h-24 w-48 items-center justify-center rounded-lg border border-dashed p-2">
          {logoId && logo.data ? (
            // biome-ignore lint/performance/noImgElement: a data URL, there is nothing to optimize.
            <img src={logo.data} alt="Logo de tu empresa" className="max-h-full max-w-full object-contain" />
          ) : (
            <p className="text-center text-muted-foreground text-sm">
              {logo.isError ? "No se pudo cargar el logo." : logoId ? "Cargando…" : "Sin logo"}
            </p>
          )}
        </div>
        {canEdit ? (
          <div className="flex flex-wrap gap-2">
            <input
              ref={input}
              type="file"
              accept="image/png,image/jpeg"
              aria-label="Archivo del logo"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                // So that choosing the same file again counts as a change.
                event.target.value = "";
                if (file) upload.mutate(file);
              }}
            />
            <Button variant="outline" size="lg" disabled={upload.isPending} onClick={() => input.current?.click()}>
              {upload.isPending ? "Subiendo…" : logoId ? "Cambiar logo" : "Subir logo"}
            </Button>
            {logoId ? (
              <Button
                variant="ghost"
                size="lg"
                disabled={upload.isPending}
                onClick={() => {
                  upload.reset();
                  setRemoving(true);
                }}
              >
                Quitar
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {upload.isError ? (
        <p role="alert" className="mt-3 text-destructive text-sm">
          {errorMessage(upload.error)}
        </p>
      ) : null}
      {removing ? (
        <FormDialog
          title="Quitar el logo"
          description="Tus próximos comprobantes saldrán sin logo."
          submitLabel="Quitar logo"
          destructive
          pending={remove.isPending}
          error={remove.error}
          onClose={() => {
            remove.reset();
            setRemoving(false);
          }}
          onSubmit={() => remove.mutate()}
        />
      ) : null}
    </Section>
  );
}
