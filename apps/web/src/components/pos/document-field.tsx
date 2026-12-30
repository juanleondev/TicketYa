"use client";

import type { Cents } from "@ticketya/shared";
import type { Ref } from "react";
import type { CartCustomer } from "@/lib/pos/cart";
import {
  chooseDocument,
  DOCUMENT_CHOICES,
  type DocumentCheck,
  type DocumentRequest,
  documentLabel,
  needsCustomer,
} from "@/lib/pos/document";
import { CustomerFields } from "./customer-dialog";

/** Digits of a complete number, to point out a typo before the seller tries to charge. */
const COMPLETE = { dni: 8, ruc: 11, ce: 12, passport: 12 } as const;

/** What the customer takes, and whose name goes in the boleta or factura. Works without connection. */
export function DocumentField({
  ref,
  request,
  onChange,
  customer,
  total,
  check,
  showErrors,
  hasFreeLine,
  comesNow,
}: {
  ref?: Ref<HTMLFieldSetElement>;
  request: DocumentRequest;
  onChange: (request: DocumentRequest) => void;
  customer: CartCustomer | null;
  total: Cents;
  check: DocumentCheck | null;
  showErrors: boolean;
  hasFreeLine: boolean;
  /** The register can ask for the document as soon as it charges. */
  comesNow: boolean;
}) {
  const { document } = request;
  const { docType, docNumber } = request.customer;
  const complete = docType !== null && docNumber.trim().length >= COMPLETE[docType];
  const numberError = showErrors || complete ? check?.number : null;
  const nameError = showErrors ? check?.name : null;

  return (
    <fieldset
      ref={ref}
      className="grid gap-3 rounded-lg border p-3"
      // The payment comes after these fields: Enter here (typed, or sent by a barcode scanner) must not charge.
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target instanceof HTMLInputElement) event.preventDefault();
      }}
    >
      <legend className="px-1 font-medium text-sm">¿Qué documento pide el cliente?</legend>
      <div className="grid grid-cols-3 gap-2">
        {DOCUMENT_CHOICES.map((choice) => (
          <label
            key={choice.value}
            className="flex min-h-12 cursor-pointer items-center justify-center rounded-lg border px-2 text-center text-sm has-checked:border-primary has-checked:bg-primary/10 has-checked:font-semibold has-checked:text-primary has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
          >
            <input
              type="radio"
              name="requested-document"
              className="sr-only"
              value={choice.value}
              checked={document === choice.value}
              onChange={() => onChange(chooseDocument(request, choice.value, customer))}
            />
            {choice.label}
          </label>
        ))}
      </div>
      {document !== "none" && (
        <>
          {needsCustomer(document, total) ? null : (
            <p className="text-muted-foreground text-sm">
              Los datos del cliente son opcionales hasta S/ 700. Para que salga su nombre, ingresa también su documento.
            </p>
          )}
          <CustomerFields
            idPrefix="document-customer"
            customer={request.customer}
            onChange={(next) => onChange({ ...request, customer: next })}
            onlyRuc={document === "factura"}
            findsName
            numberInvalid={Boolean(numberError)}
            nameInvalid={Boolean(nameError)}
          />
          {numberError || nameError ? (
            <div className="text-destructive text-sm" role="alert">
              {numberError ? <p>{numberError}</p> : null}
              {nameError ? <p>{nameError}</p> : null}
            </div>
          ) : null}
          {hasFreeLine ? (
            <p className="text-sm text-warning">
              Hay un ítem a S/ 0.00: alguien tendrá que revisar la {documentLabel(document).toLowerCase()} antes de
              emitirla.
            </p>
          ) : null}
          <p className="text-muted-foreground text-sm">
            {comesNow
              ? `La ${documentLabel(document).toLowerCase()} se imprime en unos segundos. Si no está lista, se imprime la nota de venta.`
              : `Ahora se imprime la nota de venta. La ${documentLabel(document).toLowerCase()} se imprime después, desde Historial.`}
          </p>
        </>
      )}
    </fieldset>
  );
}
