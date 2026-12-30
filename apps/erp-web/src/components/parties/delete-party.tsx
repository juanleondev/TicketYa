"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { Party } from "@ticketya/erp-api/schemas/parties";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { apiErrorMessage, apiErrorStatus, parseResponse } from "@/lib/api";
import { PARTY_KINDS, type PartyKind } from "@/lib/parties";

/** Only for the owner and the accountant, as in the API. */
export function DeleteParty({ party, kind }: { party: Party; kind: PartyKind }) {
  const { api, session } = useWorkspace();
  const router = useRouter();
  const client = useQueryClient();
  // Null while closed. The key is the same for every attempt, so repeating one whose answer was lost works.
  const [key, setKey] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: () =>
      parseResponse(
        api.parties[":id"].$delete({ param: { id: party.id } }, { headers: { "Idempotency-Key": key ?? "" } }),
      ),
    onSuccess: () => {
      refreshLists();
      // Not now: this page is about to close.
      client.invalidateQueries({ queryKey: ["party", party.id], refetchType: "none" });
    },
    onError: (error) => {
      if (apiErrorStatus(error) !== 404) return;
      // Someone else deleted it: the page says so once it loads again.
      reload();
    },
  });
  function refreshLists() {
    client.removeQueries({ queryKey: ["list"], type: "inactive" });
    client.invalidateQueries({ queryKey: ["list"] });
  }
  function reload() {
    refreshLists();
    client.invalidateQueries({ queryKey: ["party", party.id] });
  }
  // Here and not in the mutation, so that it does nothing when the user already left the page.
  const run = () => remove.mutate(undefined, { onSuccess: () => router.replace(PARTY_KINDS[kind].path) });
  if (!session.roles.some((name) => name === "owner" || name === "accountant")) return null;
  const both = party.isCustomer && party.isSupplier;
  return (
    <Dialog
      open={key !== null}
      onOpenChange={(next) => {
        if (remove.isPending) return;
        setKey(next ? crypto.randomUUID() : null);
        if (next) remove.reset();
        // It may have been deleted, with only the answer lost.
        else if (remove.isError) reload();
      }}
    >
      <DialogTrigger render={<Button variant="destructive" size="lg" className="h-11 lg:h-9" />}>
        Eliminar
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>¿Eliminar a {party.name}?</DialogTitle>
          <DialogDescription>
            {both
              ? "Es cliente y proveedor: dejará de aparecer en las dos listas. "
              : "Dejará de aparecer en tus listas. "}
            Sus datos se conservan en el historial.
          </DialogDescription>
        </DialogHeader>
        {remove.isError ? (
          <p role="alert" className="text-destructive">
            {apiErrorMessage(remove.error)}
          </p>
        ) : null}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" disabled={remove.isPending} />}>Cancelar</DialogClose>
          <Button variant="destructive" disabled={remove.isPending || remove.isSuccess} onClick={run}>
            {remove.isPending ? "Eliminando…" : "Eliminar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
