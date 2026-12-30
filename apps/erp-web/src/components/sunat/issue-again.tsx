"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { XIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FormDialog, FormError } from "@/components/form/fields";
import { type Filled, useIssuing } from "@/components/sales/use-issuing";
import { useWorkspace } from "@/components/shell/workspace";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { apiErrorStatus, InputError, parseResponse, shouldRetry } from "@/lib/api";
import { draftFrom } from "@/lib/issue-again";
import type { ClosedDocument } from "@/lib/issuing";
import { isEmpty } from "@/lib/sales-document";

/** The sales whose document was closed and that may need another one, until it is issued. */
export function IssueAgain() {
  const { closed } = useIssuing();
  if (closed.length === 0) return null;
  return (
    <Alert className="mb-6">
      <AlertTitle>Ventas que pueden necesitar otro comprobante</AlertTitle>
      <AlertDescription>
        <p>Si todavía no lo tienen, emítelo ahora, para que el stock y la deuda queden al día.</p>
        <ul className="mt-2 grid w-full gap-2">
          {closed.map((document) => (
            <Item key={document.id} closed={document} />
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

function Item({ closed }: { closed: ClosedDocument }) {
  const { api } = useWorkspace();
  const { sending, current, fill, dropClosed } = useIssuing();
  const client = useQueryClient();
  const router = useRouter();
  const [replacing, setReplacing] = useState<Filled | null>(null);

  function open(filled: Filled) {
    fill(filled);
    router.push("/sales/new");
  }
  const load = useMutation({
    mutationFn: async (): Promise<Filled> => {
      const { document } = await parseResponse(api["sales-documents"][":id"].$get({ param: { id: closed.id } }));
      const [guide] = document.guides;
      if (guide) {
        // Its goods left with the guide: as a common sale they would leave the stock again.
        throw new InputError(
          `Se emitió desde la guía ${guide.series}-${guide.number}, y eso todavía no se puede repetir aquí. Avísanos para emitirlo.`,
        );
      }
      const ids = [...new Set(document.lines.flatMap(({ productId }) => productId ?? []))];
      // Trying again keeps what already arrived: there may be many.
      const fetchOne = <T,>(kind: string, id: string, request: () => Promise<T>) =>
        client.fetchQuery({
          queryKey: ["issue-again", kind, id],
          queryFn: () => found(request()),
          retry: shouldRetry,
          staleTime: 30_000,
        });
      const customerId = document.customer?.id;
      const [customer, ...products] = await Promise.all([
        customerId
          ? fetchOne("party", customerId, () => parseResponse(api.parties[":id"].$get({ param: { id: customerId } })))
          : null,
        ...ids.map((id) => fetchOne("product", id, () => parseResponse(api.products[":id"].$get({ param: { id } })))),
      ]);
      const byId = new Map(products.flatMap((item) => (item ? [[item.product.id, item.product] as const] : [])));
      const { draft, missing } = draftFrom(document, byId, customer?.party ?? null);
      const { toReturn } = document.payment ?? {};
      const paid = toReturn && Number(toReturn) > 0 ? toReturn : null;
      return { draft, origin: { ...closed, branchId: document.branchId, missing, paid } };
    },
  });
  function start() {
    const { unconfirmed, origin } = current();
    // First what happened to that one: it may be this same sale. And one that is already open is not started again.
    if (unconfirmed || origin?.id === closed.id) return router.push("/sales/new");
    // Not an option of the mutation: that one also runs after leaving this screen.
    load.mutate(undefined, {
      onSuccess: (filled) => (isEmpty(current().draft) ? open(filled) : setReplacing(filled)),
    });
  }
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="font-medium text-foreground tabular-nums">{closed.name}</span>
      <Button
        variant="outline"
        size="lg"
        className="h-11 lg:h-9"
        aria-label={`Emitir otro por ${closed.name}`}
        disabled={load.isPending || sending !== null}
        onClick={start}
      >
        {load.isPending ? "Abriendo…" : "Emitir otro"}
      </Button>
      <Button
        variant="ghost"
        size="lg"
        className="h-11 lg:h-9"
        aria-label={`Quitar ${closed.name}: ya tiene otro comprobante`}
        disabled={load.isPending}
        onClick={() => dropClosed(closed.id)}
      >
        <XIcon /> Ya lo tiene
      </Button>
      <div className="w-full empty:hidden">
        <FormError error={load.error} />
      </div>
      {replacing ? (
        <FormDialog
          title="Tienes otro comprobante sin emitir"
          description={`Se borrará lo que escribiste, para llenarlo con los datos de ${closed.name}.`}
          submitLabel="Reemplazarlo"
          destructive
          pending={false}
          error={null}
          onClose={() => setReplacing(null)}
          onSubmit={() => open(replacing)}
        />
      ) : null}
    </li>
  );
}

/** Null when it no longer exists. */
const found = <T,>(request: Promise<T>): Promise<T | null> =>
  request.catch((error) => {
    if (apiErrorStatus(error) === 404) return null;
    throw error;
  });
