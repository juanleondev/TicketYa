"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { PartyAddress, PartyResponse } from "@ticketya/erp-api/schemas/parties";
import { useState } from "react";
import { DistrictInput } from "@/components/form/district-input";
import { Field, FormDialog, TextField } from "@/components/form/fields";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { parseResponse } from "@/lib/api";
import { changesFrom, optionalText, text } from "@/lib/forms";
import { formatAddress } from "@/lib/parties";
import { useSaveKey } from "@/lib/save-key";

type Open = { action: "add" } | { action: "edit" | "delete"; address: PartyAddress } | null;

/** Where the customer receives goods. Guides need the district. */
export function PartyAddresses({ party }: { party: PartyResponse["party"] }) {
  const [open, setOpen] = useState<Open>(null);
  const close = () => setOpen(null);
  const { addresses } = party;
  return (
    <section className="rounded-xl border bg-card p-4 shadow-sm" aria-labelledby="addresses">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="addresses" className="font-medium">
          Direcciones de entrega
        </h2>
        {party.deletedAt ? null : (
          <Button variant="outline" size="lg" className="h-11 lg:h-9" onClick={() => setOpen({ action: "add" })}>
            Agregar dirección
          </Button>
        )}
      </div>
      {addresses.length === 0 ? (
        <p className="mt-2 text-muted-foreground text-sm">No tiene direcciones de entrega.</p>
      ) : (
        <ul className="mt-2 divide-y">
          {addresses.map((address) => (
            <li key={address.id} className="flex flex-wrap items-start justify-between gap-2 py-3 text-sm last:pb-0">
              <div className="min-w-0 flex-1 basis-64">
                {address.label ? <p className="wrap-anywhere font-medium">{address.label}</p> : null}
                <p className="wrap-anywhere">{formatAddress(address)}</p>
                {address.reference ? <p className="wrap-anywhere text-muted-foreground">{address.reference}</p> : null}
              </div>
              {party.deletedAt ? null : (
                <div className="flex gap-1">
                  {(["edit", "delete"] as const).map((action) => {
                    const label = action === "edit" ? "Editar" : "Eliminar";
                    return (
                      <Button
                        key={action}
                        variant="ghost"
                        size="lg"
                        className="h-11 lg:h-9"
                        aria-label={`${label} ${address.label ?? address.address}`}
                        onClick={() => setOpen({ action, address })}
                      >
                        {label}
                      </Button>
                    );
                  })}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {open?.action === "delete" ? (
        <DeleteAddress partyId={party.id} address={open.address} onClose={close} />
      ) : open ? (
        <AddressDialog partyId={party.id} address={"address" in open ? open.address : null} onClose={close} />
      ) : null}
    </section>
  );
}

/** Loads the customer again after a change. Also after an error: it may be saved, with only the answer lost. */
function useReload(partyId: string, onClose: () => void) {
  const client = useQueryClient();
  const reload = () => client.invalidateQueries({ queryKey: ["party", partyId] });
  return {
    onSuccess: () => {
      reload();
      onClose();
    },
    onError: () => {
      reload();
    },
  };
}

function AddressDialog({
  partyId,
  address,
  onClose,
}: {
  partyId: string;
  address: PartyAddress | null;
  onClose: () => void;
}) {
  const { api } = useWorkspace();
  const [opened] = useState(address);
  const keyOf = useSaveKey();
  const save = useMutation({
    mutationFn: async (data: FormData) => {
      const values = {
        label: optionalText(data, "label"),
        address: text(data, "address"),
        ubigeo: optionalText(data, "ubigeo"),
        reference: optionalText(data, "reference"),
      };
      const addresses = api.parties[":id"].addresses;
      if (!opened) return parseResponse(addresses.$post({ param: { id: partyId }, json: values }, keyOf(values)));
      const json = changesFrom(opened, values);
      const param = { id: partyId, addressId: opened.id };
      return json && parseResponse(addresses[":addressId"].$patch({ param, json }, keyOf(json)));
    },
    ...useReload(partyId, onClose),
  });
  return (
    <FormDialog
      title={opened ? "Editar dirección" : "Nueva dirección de entrega"}
      pending={save.isPending}
      error={save.error}
      onClose={onClose}
      onSubmit={(data) => save.mutate(data)}
      submitLabel="Guardar"
    >
      <TextField
        name="label"
        label="Nombre"
        hint="Para reconocerla: «Obra Surco», «Almacén»."
        defaultValue={opened?.label ?? ""}
        maxLength={80}
      />
      <TextField
        name="address"
        label="Dirección"
        defaultValue={opened?.address}
        required
        // Not only spaces.
        pattern=".*\S.*"
        title="Escribe la dirección."
        maxLength={300}
      />
      <Field label="Distrito" htmlFor="ubigeo" hint="Lo necesitas para las guías de remisión.">
        <DistrictInput
          id="ubigeo"
          name="ubigeo"
          className="h-11 lg:h-9"
          defaultValue={opened?.ubigeo}
          readOnly={save.isPending}
        />
      </Field>
      <TextField
        name="reference"
        label="Referencia"
        hint="Indicaciones para quien entrega."
        defaultValue={opened?.reference ?? ""}
        maxLength={300}
      />
    </FormDialog>
  );
}

function DeleteAddress({ partyId, address, onClose }: { partyId: string; address: PartyAddress; onClose: () => void }) {
  const { api } = useWorkspace();
  const keyOf = useSaveKey();
  const remove = useMutation({
    mutationFn: () =>
      parseResponse(
        api.parties[":id"].addresses[":addressId"].$delete(
          { param: { id: partyId, addressId: address.id } },
          keyOf(address.id),
        ),
      ),
    ...useReload(partyId, onClose),
  });
  return (
    <FormDialog
      title={`¿Eliminar ${address.label ?? "esta dirección"}?`}
      description={`${formatAddress(address)}. Se conserva en el historial.`}
      pending={remove.isPending}
      error={remove.error}
      onClose={onClose}
      onSubmit={() => remove.mutate()}
      submitLabel="Eliminar"
      destructive
    />
  );
}
