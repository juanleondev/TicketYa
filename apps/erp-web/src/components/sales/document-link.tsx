"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SalesDocument } from "@ticketya/erp-api/schemas/sales-documents";
import { formatLimaDateTime } from "@ticketya/shared";
import { CheckIcon, CopyIcon, LinkIcon } from "lucide-react";
import { useRef, useState } from "react";
import { ErrorState } from "@/components/common";
import { FormError, Section } from "@/components/form/fields";
import { type Confirmation, ConfirmDialog } from "@/components/form/save-dialog";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { parseResponse } from "@/lib/api";
import { isPrintable } from "@/lib/printed-document";
import { hasOpenVoid } from "@/lib/sales-void";
import { deliveriesQuery } from "./deliveries";
import { readsSending, useSending } from "./use-sending";

/** The link with which the customer downloads a document without an account: to make it, copy it and turn it off. */
export function DocumentLink({ document }: { document: SalesDocument }) {
  const { api, session } = useWorkspace();
  const { id } = document;
  const mayRead = readsSending(session.roles);
  const sending = useSending(document);
  const queryClient = useQueryClient();
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const queryKey = ["document-link", id];
  const link = useQuery({
    queryKey,
    queryFn: async () => (await parseResponse(api["sales-documents"][":id"].link.$get({ param: { id } }))).link,
    enabled: mayRead,
  });
  const create = useMutation({
    mutationFn: () => parseResponse(api["sales-documents"][":id"].link.$post({ param: { id } })),
    onSuccess: (body) => queryClient.setQueryData(queryKey, body.link),
    // It may have been made by someone else, or the document may no longer be given.
    onError: () => {
      queryClient.invalidateQueries({ queryKey });
      queryClient.invalidateQueries({ queryKey: ["sales-document", id] });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: deliveriesQuery(api, id).queryKey }),
  });
  // The same as to print it: the page of the customer has the same paper.
  const mayGive =
    !hasOpenVoid(document) && isPrintable(document.status, sending.data?.lastDay) && Boolean(sending.data?.hash);
  if (mayRead && link.isError && link.data === undefined) {
    return (
      <Section title="Enlace para el cliente">
        <ErrorState error={link.error} onRetry={link.refetch} />
      </Section>
    );
  }
  if (!mayRead || link.data === undefined || (!link.data && !mayGive && !create.error)) return null;

  // Only once it is known: until then it is not said that a good link does not work.
  const stopped = sending.data && !isPrintable(document.status, sending.data.lastDay);
  const turnOff = () =>
    setConfirmation({
      title: "Desactivar el enlace",
      description:
        "Quien lo tenga ya no podrá abrir el comprobante. Si después creas otro enlace, será distinto y tendrás que enviarlo de nuevo.",
      label: "Desactivar",
      destructive: true,
      run: async (options) => {
        await parseResponse(api["sales-documents"][":id"].link.$delete({ param: { id } }, options));
        create.reset();
      },
    });
  return (
    <Section title="Enlace para el cliente">
      <div className="grid gap-3 text-sm">
        {link.data ? (
          <>
            <p className="text-muted-foreground">
              Con este enlace el cliente descarga el PDF y el XML sin tener una cuenta. Activo desde el{" "}
              {formatLimaDateTime(link.data.at)}.
            </p>
            {stopped ? <p>Ahora quien lo abra verá que el comprobante no está disponible.</p> : null}
            <Address key={link.data.token} url={`${window.location.origin}/d/${link.data.token}`} />
            <Button variant="ghost" className="h-11 justify-self-start text-destructive lg:h-8" onClick={turnOff}>
              Desactivar enlace
            </Button>
          </>
        ) : (
          <>
            <p className="text-muted-foreground">
              El cliente podrá descargar el PDF y el XML sin tener una cuenta. Al crearlo, el comprobante cuenta como
              entregado: ya no se podrá anular{document.credits ? "" : ", solo corregir con una nota de crédito"}.
            </p>
            <Button
              variant="outline"
              className="h-11 justify-self-start lg:h-8"
              disabled={create.isPending || !mayGive}
              onClick={() => create.mutate()}
            >
              <LinkIcon /> Crear enlace
            </Button>
          </>
        )}
        {create.error && !link.data ? <FormError error={create.error} /> : null}
      </div>
      {confirmation ? <ConfirmDialog confirmation={confirmation} onClose={() => setConfirmation(null)} /> : null}
    </Section>
  );
}

function Address({ url }: { url: string }) {
  const field = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState<boolean | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      // Not allowed by the browser: it is left selected, to copy it by hand.
      field.current?.select();
      setCopied(false);
    }
  };
  return (
    <>
      <Input
        ref={field}
        readOnly
        value={url}
        aria-label="Enlace del comprobante"
        className="h-11 lg:h-8"
        onFocus={(event) => event.target.select()}
      />
      <Button variant="outline" className="h-11 justify-self-start lg:h-8" onClick={copy}>
        {copied ? <CheckIcon /> : <CopyIcon />} {copied ? "Enlace copiado" : "Copiar enlace"}
      </Button>
      {copied === false ? <p role="alert">El navegador no dejó copiarlo. Cópialo desde el recuadro.</p> : null}
    </>
  );
}
