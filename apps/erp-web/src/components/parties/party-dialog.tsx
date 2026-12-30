"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { FoundDocument, Party } from "@ticketya/erp-api/schemas/parties";
import { type ComponentProps, type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { AmountInput } from "@/components/form/amount-input";
import { DistrictInput } from "@/components/form/district-input";
import { Field, FormError, SaveButton } from "@/components/form/fields";
import { moveWithKeys } from "@/components/form/form-keys";
import { useLeaveGuard } from "@/components/form/leave-guard";
import { useWorkspace } from "@/components/shell/workspace";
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
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { parseResponse } from "@/lib/api";
import { CURRENCIES, canSetCredit, DOC_TYPES, PARTY_KINDS, type PartyKind } from "@/lib/parties";
import {
  changeDocument,
  changesOf,
  check,
  cleanNumber,
  differs,
  documentToLookUp,
  fillIn,
  isWrongRuc,
  type PartyErrors,
  type PartyValues,
  sameDocument,
  takeFound,
  valuesOf,
} from "@/lib/party-form";
import { useSaveKey } from "@/lib/save-key";
import { LookupNotice } from "./lookup-notice";

type TextName = Exclude<
  { [Name in keyof PartyValues]: PartyValues[Name] extends string ? Name : never }[keyof PartyValues],
  "docType" | "supplierCurrency"
>;

const WRONG = "[aria-invalid=true], input:invalid";

/**
 * Registers a customer or a supplier, or edits one. Mount it to open it, over any screen: a purchase
 * or a document keeps what was typed in it, and gets the one that was saved or chosen in `onDone`.
 */
export function PartyDialog({
  kind,
  party = null,
  docNumber = "",
  onDone,
  onClose,
}: {
  kind: PartyKind;
  /** The one to edit. */
  party?: Party | null;
  /** What was already typed of the document of a new one. */
  docNumber?: string;
  onDone: (party: Party) => void;
  onClose: () => void;
}) {
  const { api, session } = useWorkspace();
  const client = useQueryClient();
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const number = useRef<HTMLInputElement>(null);
  // The last field that was used, to go back to it after asking.
  const field = useRef<HTMLElement>(null);
  // What it was opened with, although the page behind loads something newer.
  const [opened] = useState(party);
  const [initial] = useState(() => ({ ...valuesOf(party, kind), ...(docNumber && { docNumber }) }));
  const [values, setValues] = useState(initial);
  // Nothing is marked as wrong before the first attempt to save. Each one looks for what is.
  const [attempts, setAttempts] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const keyOf = useSaveKey();
  const credit = canSetCredit(session.roles);
  const { one } = PARTY_KINDS[kind];
  // The API refuses it: another document resets the credit, and they cannot give it.
  const fixedDocument = !credit && opened !== null && (opened.paymentTermDays > 0 || Number(opened.creditLimit) > 0);
  const checked = check(values, credit);
  const errors: PartyErrors = (attempts > 0 && checked.errors) || {};
  const changed = JSON.stringify(values) !== JSON.stringify(initial);

  const toLookUp = opened && sameDocument(values, opened) ? null : documentToLookUp(values);
  const lookup = useQuery({
    queryKey: ["party-lookup", toLookUp],
    queryFn: () =>
      parseResponse(
        api.parties.lookup.$post(
          { json: toLookUp as NonNullable<typeof toLookUp> },
          // Guardar waits for it, but not forever.
          { init: { signal: AbortSignal.timeout(8_000) } },
        ),
      ),
    enabled: toLookUp !== null,
    // Each one may cost money, and the user can go on without it.
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  });
  const looking = toLookUp !== null && lookup.isFetching;
  const result = toLookUp ? lookup.data : undefined;
  // What the lookup wrote in the form, to know it from what the user typed.
  const filled = useRef<FoundDocument | null>(null);
  useEffect(() => {
    if (result?.status !== "found") return;
    const before = filled.current;
    filled.current = result.data;
    setValues((current) => fillIn(current, before, result.data));
  }, [result]);

  const save = useMutation({
    mutationFn: async (json: Parameters<typeof changesOf>[1]) => {
      if (!opened) return (await parseResponse(api.parties.$post({ json }, keyOf(json)))).party;
      const changes = changesOf(opened, json);
      if (!changes) return opened;
      return (
        await parseResponse(api.parties[":id"].$patch({ param: { id: opened.id }, json: changes }, keyOf(changes)))
      ).party;
    },
    onSuccess: refresh,
    // It may be saved, with only the answer lost, or deleted by someone else: the page behind must say so.
    onError: () => refresh(opened),
  });
  const addRole = useMutation({
    mutationFn: async (registered: Party) => {
      const json = kind === "customer" ? { isCustomer: true } : { isSupplier: true };
      return (await parseResponse(api.parties[":id"].$patch({ param: { id: registered.id }, json }))).party;
    },
    onSuccess: refresh,
  });
  const pending = save.isPending || addRole.isPending;

  function refresh(current: Party | null) {
    client.removeQueries({ queryKey: ["list"], type: "inactive" });
    client.invalidateQueries({ queryKey: ["list"] });
    if (current) client.invalidateQueries({ queryKey: ["party", current.id] });
  }
  // Not in the mutations: `onDone` may open another page, and the user may have left already.
  const done = { onSuccess: onDone };

  // Closing the tab or going back would lose it. Leaving through the screen is asked below.
  const guard = useLeaveGuard(changed);

  function set(next: Partial<PartyValues>) {
    setValues((current) => ({ ...current, ...next }));
    setLeaving(false);
    save.reset();
    addRole.reset();
  }

  function setDocument(document: Partial<Pick<PartyValues, "docType" | "docNumber">>) {
    const next = changeDocument(values, document, filled.current, opened);
    if (!sameDocument(next, { ...values, docNumber: cleanNumber(values.docNumber) })) filled.current = null;
    set(next);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    // The events of React go through portals: the form behind must not be sent too.
    event.stopPropagation();
    if (pending || looking || result?.status === "registered") return;
    setAttempts((count) => count + 1);
    // The district is wrong on its own while it is not one of the list.
    if (checked.request && !form.current?.querySelector(WRONG)) save.mutate(checked.request, done);
  }
  // The first one that is wrong, once it is marked.
  useEffect(() => {
    if (attempts > 0) form.current?.querySelector<HTMLElement>(WRONG)?.focus();
  }, [attempts]);
  // The fields and the button are disabled while it saves, which takes the focus away.
  useEffect(() => {
    if (save.isError) form.current?.querySelector<HTMLElement>("[type=submit]")?.focus();
  }, [save.isError]);

  const close = () => {
    if (pending) return;
    // Only its button discards: the first press may have gone unnoticed.
    // A district that was typed and not chosen is not in the values.
    if (changed || form.current?.querySelector(":invalid:not(fieldset)")) setLeaving(true);
    else onClose();
  };

  const control = (name: keyof PartyValues) => ({
    id: `${id}-${name}`,
    className: "h-11 lg:h-9",
    "aria-invalid": errors[name] ? true : undefined,
    "aria-describedby": errors[name] ? `${id}-${name}-error` : undefined,
  });
  const text = (name: TextName, label: string, props: ComponentProps<"input"> & { hint?: string } = {}) => {
    const { hint, ...input } = props;
    return (
      <Field label={label} htmlFor={`${id}-${name}`} hint={hint} error={errors[name]}>
        <Input
          {...control(name)}
          autoComplete="off"
          value={values[name]}
          onChange={(event) => set({ [name]: event.target.value })}
          {...input}
        />
      </Field>
    );
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : close())} disablePointerDismissal>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl"
        // Not `autoFocus`: closing would not give the focus back to the button that opened it.
        initialFocus={opened ? undefined : number}
      >
        <form ref={form} className="grid gap-4" onSubmit={submit} onKeyDown={moveWithKeys} noValidate>
          <DialogHeader>
            <DialogTitle>{opened ? `Editar ${one}` : `Nuevo ${one}`}</DialogTitle>
            <DialogDescription>
              {opened
                ? "Cambia lo que necesites y guarda."
                : `Escribe su ${kind === "supplier" ? "RUC" : "RUC o DNI"} y buscamos sus datos.`}
            </DialogDescription>
          </DialogHeader>
          <fieldset
            disabled={pending}
            className="grid gap-4"
            onFocus={(event) => {
              field.current = event.target;
            }}
          >
            <Block>
              <Field label="Documento" htmlFor={`${id}-docType`}>
                <NativeSelect
                  {...control("docType")}
                  disabled={fixedDocument}
                  value={values.docType}
                  onChange={(event) => setDocument({ docType: event.target.value as PartyValues["docType"] })}
                >
                  {Object.entries(DOC_TYPES).map(([type, label]) => (
                    <NativeSelectOption key={type} value={type} disabled={values.isSupplier && type !== "ruc"}>
                      {label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
              {text("docNumber", "Número", {
                ref: number,
                disabled: fixedDocument,
                hint: fixedDocument ? "Tiene crédito: solo el dueño o el contador pueden cambiarlo." : undefined,
                inputMode: values.docType === "ruc" || values.docType === "dni" ? "numeric" : "text",
                onChange: (event) => setDocument({ docNumber: event.target.value }),
              })}
              <div className="empty:hidden sm:col-span-2">
                {isWrongRuc(values) && !errors.docNumber ? (
                  <p role="status" className="text-sm text-warning">
                    Revisa el RUC: algún dígito no es correcto.
                  </p>
                ) : (
                  <LookupNotice
                    docType={values.docType}
                    loading={looking}
                    failed={toLookUp !== null && lookup.isError}
                    result={result}
                    name={values.name}
                    differs={result?.status === "found" && differs(values, result.data)}
                    kind={kind}
                    onTake={(found) => {
                      filled.current = found;
                      set(takeFound(values, found));
                    }}
                    onUse={opened ? null : onDone}
                    onAddRole={() => result?.status === "registered" && addRole.mutate(result.party, done)}
                  />
                )}
              </div>
              {text("name", values.docType === "ruc" ? "Razón social" : "Nombre completo", { maxLength: 200 })}
              {text("tradeName", "Nombre comercial", { maxLength: 200 })}
              {text("address", "Dirección fiscal", { maxLength: 300 })}
              <Field label="Distrito" htmlFor={`${id}-ubigeo`}>
                <DistrictInput
                  {...control("ubigeo")}
                  value={values.ubigeo}
                  onChange={(ubigeo) => set({ ubigeo })}
                  disabled={pending}
                />
              </Field>
            </Block>
            <Block title="Contacto">
              {text("contactName", "Nombre", { maxLength: 200 })}
              {text("contactPhone", "Teléfono", { maxLength: 40, inputMode: "tel" })}
              {text("contactEmail", "Correo", { maxLength: 200, inputMode: "email" })}
            </Block>
            <Block title="Relación con tu negocio">
              <div className="flex flex-wrap gap-x-6 gap-y-1 sm:col-span-2">
                <Check
                  {...control("isCustomer")}
                  label="Es cliente"
                  checked={values.isCustomer}
                  onChange={(isCustomer) => set({ isCustomer })}
                />
                <Check
                  {...control("isSupplier")}
                  label="Es proveedor"
                  checked={values.isSupplier}
                  disabled={values.docType !== "ruc" && !values.isSupplier}
                  onChange={(isSupplier) => set({ isSupplier })}
                />
                {values.docType !== "ruc" ? (
                  <p className="self-center text-muted-foreground text-xs">Un proveedor necesita RUC.</p>
                ) : null}
              </div>
              {errors.isCustomer ? (
                <p id={`${id}-isCustomer-error`} role="alert" className="text-destructive text-xs sm:col-span-2">
                  {errors.isCustomer}
                </p>
              ) : null}
              {values.isCustomer ? (
                <>
                  {credit ? (
                    <>
                      {text("paymentTermDays", "Días de crédito", { inputMode: "numeric", hint: "0 es al contado." })}
                      <Field
                        label="Límite de crédito (S/)"
                        htmlFor={`${id}-creditLimit`}
                        error={errors.creditLimit}
                        hint={
                          opened && !sameDocument(values, opened)
                            ? "Es otro documento: confirma su crédito."
                            : undefined
                        }
                      >
                        <AmountInput
                          {...control("creditLimit")}
                          value={values.creditLimit}
                          onChange={(creditLimit) => set({ creditLimit })}
                        />
                      </Field>
                    </>
                  ) : null}
                  {text("sellerName", "Vendedor que lo atiende", { maxLength: 200 })}
                </>
              ) : null}
              {values.isSupplier ? (
                <Field label="Moneda en la que factura" htmlFor={`${id}-supplierCurrency`}>
                  <NativeSelect
                    {...control("supplierCurrency")}
                    value={values.supplierCurrency}
                    onChange={(event) =>
                      set({ supplierCurrency: event.target.value as PartyValues["supplierCurrency"] })
                    }
                  >
                    {Object.entries(CURRENCIES).map(([currency, label]) => (
                      <NativeSelectOption key={currency} value={currency}>
                        {label}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
              ) : null}
            </Block>
          </fieldset>
          <FormError error={save.error ?? addRole.error} />
          {leaving ? (
            <DialogFooter className="sm:items-center">
              <p role="alert" className="text-sm sm:mr-auto">
                ¿Descartas lo que escribiste?
              </p>
              <Button
                type="button"
                variant="outline"
                size="lg"
                className="h-11 lg:h-9"
                autoFocus
                onClick={() => {
                  setLeaving(false);
                  field.current?.focus();
                }}
              >
                Seguir editando
              </Button>
              <Button type="button" variant="destructive" size="lg" className="h-11 lg:h-9" onClick={onClose}>
                Descartar
              </Button>
            </DialogFooter>
          ) : (
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="lg"
                className="h-11 lg:h-9"
                onClick={close}
                disabled={pending}
              >
                Cancelar
              </Button>
              {result?.status === "registered" ? null : <SaveButton pending={pending || looking}>Guardar</SaveButton>}
            </DialogFooter>
          )}
        </form>
        {guard.dialog}
      </DialogContent>
    </Dialog>
  );
}

function Block({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
      {title ? <h3 className="border-t pt-3 font-medium sm:col-span-2">{title}</h3> : null}
      {children}
    </div>
  );
}

function Check({
  label,
  onChange,
  className: _,
  ...props
}: { label: string; onChange: (checked: boolean) => void } & Omit<ComponentProps<"input">, "onChange">) {
  return (
    <label className="flex min-h-11 items-center gap-2 text-sm has-disabled:opacity-50 lg:min-h-9">
      <input
        type="checkbox"
        className="size-4 accent-primary"
        onChange={(event) => onChange(event.target.checked)}
        {...props}
      />
      {label}
    </label>
  );
}
