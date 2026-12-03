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
  const numeric = docType === "dni" || docType === "ruc";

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
      <div className="grid grid-cols-[9rem_1fr] gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="customer-doc-type">Documento</Label>
          <NativeSelect
            id="customer-doc-type"
            className="w-full [&_select]:h-12 [&_select]:text-base"
            value={docType}
            onChange={(event) => setDocType(event.target.value as CustomerDocType | "")}
          >
            {CUSTOMER_DOC_TYPES.map((type) => (
              <NativeSelectOption key={type.value} value={type.value}>
                {type.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="customer-doc-number">Número</Label>
          <Input
            id="customer-doc-number"
            className="h-12 text-base"
            inputMode={numeric ? "numeric" : "text"}
            maxLength={20}
            autoComplete="off"
            value={docNumber}
            onChange={(event) => {
              setDocNumber(event.target.value);
              setError(null);
            }}
            aria-invalid={error !== null}
          />
        </div>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="customer-name">Nombre o razón social</Label>
        <Input
          id="customer-name"
          className="h-12 text-base"
          maxLength={200}
          autoComplete="off"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
        />
      </div>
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
