"use client";

import type { Party } from "@ticketya/erp-api/schemas/parties";
import { PlusIcon, XIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { SearchInput } from "@/components/form/search-input";
import { PartyDialog } from "@/components/parties/party-dialog";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { parseResponse } from "@/lib/api";
import { formatAddress, formatDocument, formatTaxStatus, hasTaxProblem } from "@/lib/parties";

/** Who the document is for: one that is registered, or a new one without leaving the screen. */
export function CustomerPicker({
  customer,
  optional,
  anyone = false,
  error,
  onChange,
}: {
  customer: Party | null;
  optional: boolean;
  /** Also suppliers. */
  anyone?: boolean;
  error?: string;
  onChange: (customer: Party | null) => void;
}) {
  const { api } = useWorkspace();
  const id = useId();
  const [adding, setAdding] = useState(false);
  const change = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  // What had the focus is gone after choosing, and after "Cambiar".
  const customerId = customer?.id;
  const before = useRef(customerId);
  useEffect(() => {
    if (before.current === customerId) return;
    before.current = customerId;
    (customerId ? change : search).current?.focus();
  }, [customerId]);
  const message = error ? (
    <p id={`${id}-error`} role="alert" className="text-destructive text-sm">
      {error}
    </p>
  ) : null;

  if (customer) {
    return (
      <div className="grid gap-2">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 text-sm">
            <p className="font-medium text-base">{customer.name}</p>
            <p className="text-muted-foreground tabular-nums">{formatDocument(customer)}</p>
            <p className="text-muted-foreground">{formatAddress(customer)}</p>
            {hasTaxProblem(customer) ? (
              <p className="mt-1 text-warning">SUNAT lo reporta como {formatTaxStatus(customer)}.</p>
            ) : null}
          </div>
          <Button
            ref={change}
            variant="outline"
            size="lg"
            className="h-11 lg:h-9"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-error` : undefined}
            onClick={() => onChange(null)}
          >
            <XIcon /> Cambiar
          </Button>
        </div>
        {message}
      </div>
    );
  }
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-2">
        <div className="min-w-60 flex-1">
          <SearchInput<Party>
            inputRef={search}
            label={anyone ? "Buscar cliente o proveedor" : "Buscar cliente"}
            placeholder="Busca por nombre, RUC o DNI"
            queryKey={[anyone ? "party-search" : "customer"]}
            search={async (q) =>
              (
                await parseResponse(
                  api.parties.search.$post({ json: { q, role: anyone ? undefined : "customer", pageSize: "10" } }),
                )
              ).parties
            }
            itemKey={(party) => party.id}
            itemLabel={(party) => party.name}
            renderItem={(party) => (
              <span className="grid min-w-0">
                <span className="truncate font-medium">{party.name}</span>
                <span className="text-muted-foreground text-xs tabular-nums">{formatDocument(party)}</span>
              </span>
            )}
            isExact={(party, text) => party.docNumber.toLowerCase() === text.toLowerCase()}
            none={anyone ? "Nadie coincide. Puedes registrarlo." : "Ningún cliente coincide. Puedes registrarlo."}
            invalid={Boolean(error)}
            describedBy={error ? `${id}-error` : undefined}
            onChoose={(party) => onChange(party)}
          />
        </div>
        <Button variant="outline" size="lg" className="h-11 lg:h-9" onClick={() => setAdding(true)}>
          <PlusIcon /> Nuevo cliente
        </Button>
      </div>
      {message ??
        (optional ? (
          <p className="text-muted-foreground text-sm">Opcional: puedes emitir la boleta sin datos del cliente.</p>
        ) : null)}
      {adding ? (
        <PartyDialog
          kind="customer"
          onDone={(party) => {
            setAdding(false);
            onChange(party);
          }}
          onClose={() => setAdding(false)}
        />
      ) : null}
    </div>
  );
}
