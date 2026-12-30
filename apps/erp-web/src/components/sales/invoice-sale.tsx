"use client";

import { useMutation } from "@tanstack/react-query";
import type { Party } from "@ticketya/erp-api/schemas/parties";
import type { InvoiceRegisterSaleRequest, RegisterSale } from "@ticketya/erp-api/schemas/register-sales";
import { isValidRuc } from "@ticketya/shared";
import { useState } from "react";
import { FormDialog } from "@/components/form/fields";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/lib/amounts";
import { InputError, parseResponse } from "@/lib/api";
import { DOCUMENT_TYPES, type DocumentType } from "@/lib/sales-document";
import { useSaveKey } from "@/lib/save-key";
import { Choice } from "./choice";
import { CustomerPicker } from "./customer-picker";
import { useSaleChanged } from "./use-sale-changed";

type Source = "typed" | "other" | "none";

/** Issues the document of a register sale, as it was asked for or with what the seller typed wrong corrected. */
export function InvoiceSale({ sale }: { sale: RegisterSale }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-2">
      <Button size="lg" className="h-11 lg:h-9" onClick={() => setOpen(true)}>
        Emitir comprobante
      </Button>
      {open ? <InvoiceDialog sale={sale} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

function InvoiceDialog({ sale, onClose }: { sale: RegisterSale; onClose: () => void }) {
  const { api } = useWorkspace();
  const { show, refresh } = useSaleChanged();
  const saveKey = useSaveKey();
  // A name without its document is not a customer: the document would go out without one.
  const typed = sale.customer?.docNumber
    ? [sale.customer.name, sale.customer.docNumber].filter(Boolean).join(" · ")
    : null;
  const [type, setType] = useState<DocumentType>(sale.requestedDocument ?? "boleta");
  const [source, setSource] = useState<Source>(() => {
    // What the seller typed is what did not work, or may be.
    if (sale.documentProblem?.code === "customer") return "other";
    if (sale.documentProblem?.code === "document" && typed) return "other";
    return typed ? "typed" : "none";
  });
  const [customer, setCustomer] = useState<Party | null>(null);
  const chosen = type === "factura" && source === "none" ? "other" : source;
  const issue = useMutation({
    mutationFn: async () => {
      if (chosen === "other" && !customer) throw new InputError("Elige el cliente.");
      if (
        type === "factura" &&
        chosen === "other" &&
        !(customer?.docType === "ruc" && isValidRuc(customer.docNumber))
      ) {
        throw new InputError("Una factura necesita un cliente con RUC. Si no tiene, emite una boleta.");
      }
      const json: InvoiceRegisterSaleRequest = {
        type,
        ...(chosen === "other" && { customerId: customer?.id }),
        ...(chosen === "none" && { customerId: null }),
      };
      const request = api["register-sales"][":id"].document.$post({ param: { id: sale.id }, json }, saveKey(json));
      return (await parseResponse(request)).sale;
    },
    onSuccess: (after) => {
      onClose();
      return show(after);
    },
    onError: (error) => {
      // Someone else may have issued or voided it, or this try did and its answer was lost.
      if (!(error instanceof InputError)) refresh(sale.id);
    },
  });
  const sources: Partial<Record<Source, string>> = {
    ...(typed && { typed: "El de la caja" }),
    other: "Elegir cliente",
    ...(type === "boleta" && { none: "Sin datos" }),
  };
  return (
    <FormDialog
      title={`Emitir ${DOCUMENT_TYPES[type].toLowerCase()}`}
      description={`Por ${formatMoney(sale.total ?? "0", "PEN")}, con los productos de la venta. Su stock ya salió.`}
      pending={issue.isPending}
      error={issue.error}
      onClose={onClose}
      onSubmit={() => issue.mutate()}
      submitLabel={`Emitir ${DOCUMENT_TYPES[type].toLowerCase()}`}
    >
      <fieldset disabled={issue.isPending} onChange={() => issue.reset()} className="grid min-w-0 gap-4">
        <Choice legend="Tipo" name="type" options={DOCUMENT_TYPES} value={type} onChange={setType} />
        <Choice
          legend="Cliente"
          name="source"
          options={sources as Record<Source, string>}
          value={chosen}
          onChange={setSource}
        />
        {chosen === "typed" ? <p className="text-sm">{typed}</p> : null}
        {chosen === "other" ? (
          // The form of a new customer opens from here, and what it sends would also reach this one.
          <div onSubmit={(event) => event.stopPropagation()}>
            <CustomerPicker
              customer={customer}
              optional={false}
              onChange={(party) => {
                issue.reset();
                setCustomer(party);
              }}
            />
          </div>
        ) : null}
      </fieldset>
    </FormDialog>
  );
}
