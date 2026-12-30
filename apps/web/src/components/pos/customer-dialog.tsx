"use client";

import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import type { CartCustomer, CustomerDocType } from "@/lib/pos/cart";
import { CUSTOMER_DOC_TYPES, validateCustomer } from "@/lib/pos/customer";

/** Document and name of a customer. `onlyRuc` hides the type: a factura takes no other. */
export function CustomerFields({
  idPrefix,
  customer,
  onChange,
  onlyRuc = false,
  numberInvalid = false,
  nameInvalid = false,
}: {
  idPrefix: string;
  customer: CartCustomer;
  onChange: (customer: CartCustomer) => void;
  onlyRuc?: boolean;
  numberInvalid?: boolean;
  nameInvalid?: boolean;
}) {
  const numeric = customer.docType === "dni" || customer.docType === "ruc";
  return (
    <>
      <div className={onlyRuc ? "grid" : "grid grid-cols-[9rem_1fr] gap-3"}>
        {onlyRuc ? null : (
          <div className="grid gap-1.5">
            <Label htmlFor={`${idPrefix}-doc-type`}>Documento</Label>
            <NativeSelect
              id={`${idPrefix}-doc-type`}
              className="w-full [&_select]:h-12 [&_select]:text-base"
              value={customer.docType ?? ""}
              onChange={(event) =>
                onChange({ ...customer, docType: (event.target.value as CustomerDocType | "") || null })
              }
            >
              {CUSTOMER_DOC_TYPES.map((type) => (
                <NativeSelectOption key={type.value} value={type.value}>
                  {type.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
        )}
        <div className="grid gap-1.5">
          <Label htmlFor={`${idPrefix}-doc-number`}>{onlyRuc ? "RUC" : "Número"}</Label>
          <Input
            id={`${idPrefix}-doc-number`}
            className="h-12 text-base"
            inputMode={numeric ? "numeric" : "text"}
            maxLength={20}
            autoComplete="off"
            value={customer.docNumber}
            onChange={(event) => onChange({ ...customer, docNumber: event.target.value })}
            aria-invalid={numberInvalid}
          />
        </div>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`${idPrefix}-name`}>{onlyRuc ? "Razón social" : "Nombre o razón social"}</Label>
        <Input
          id={`${idPrefix}-name`}
          className="h-12 text-base"
          maxLength={200}
          autoComplete="off"
          value={customer.name}
          onChange={(event) => onChange({ ...customer, name: event.target.value })}
          aria-invalid={nameInvalid}
        />
      </div>
    </>
  );
}

interface CustomerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  customer: CartCustomer | null;
  onSave: (customer: CartCustomer | null) => void;
}

export function CustomerDialog({ open, onOpenChange, customer, onSave }: CustomerDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-lg">Cliente</DialogTitle>
          <DialogDescription>Opcional. Se imprime en el ticket.</DialogDescription>
        </DialogHeader>
        {open && (
          <CustomerForm
            initial={customer}
            onCancel={() => onOpenChange(false)}
            onSave={(value) => {
              onSave(value);
              onOpenChange(false);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function CustomerForm({
  initial,
  onSave,
  onCancel,
}: {
  initial: CartCustomer | null;
  onSave: (customer: CartCustomer | null) => void;
  onCancel: () => void;
}) {
  const [docType, setDocType] = useState<CustomerDocType | "">(initial?.docType ?? "dni");
  const [docNumber, setDocNumber] = useState(initial?.docNumber ?? "");
  const [name, setName] = useState(initial?.name ?? "");
  const [error, setError] = useState<string | null>(null);

  function save(event: FormEvent) {
    event.preventDefault();
    const customer: CartCustomer = { docType: docType || null, docNumber, name };
    const problem = validateCustomer(customer);
    if (problem) {
      setError(problem);
      return;
    }
    onSave(docNumber.trim() === "" && name.trim() === "" ? null : customer);
  }

  return (
    <form onSubmit={save} className="grid gap-4" noValidate>
      <CustomerFields
        idPrefix="customer"
        customer={{ docType: docType || null, docNumber, name }}
        onChange={(customer) => {
          setDocType(customer.docType ?? "");
          setDocNumber(customer.docNumber);
          setName(customer.name);
          setError(null);
        }}
        numberInvalid={error !== null}
      />
      <p className="min-h-5 text-destructive text-sm" role="alert">
        {error}
      </p>
      <DialogFooter>
        {initial && (
          <Button type="button" variant="ghost" className="h-11 sm:mr-auto" onClick={() => onSave(null)}>
            Quitar cliente
          </Button>
        )}
        <Button type="button" variant="outline" className="h-11" onClick={onCancel}>
          Cancelar
        </Button>
        <Button type="submit" className="h-11 px-5">
          Guardar
        </Button>
      </DialogFooter>
    </form>
  );
}
