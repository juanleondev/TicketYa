"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CountedProducts } from "@ticketya/erp-api/schemas/fields";
import type { Product } from "@ticketya/erp-api/schemas/products";
import { type Purchase, supplierNumberSchema, supplierSeriesSchema } from "@ticketya/erp-api/schemas/purchases";
import { toLimaDateString } from "@ticketya/shared";
import { Loader2Icon, PlusIcon, Trash2Icon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ComponentProps, type FormEvent, type KeyboardEvent, type Ref, useEffect, useRef, useState } from "react";
import { BackLink, EmptyState, ErrorState, Notice, PageHeader } from "@/components/common";
import { AmountInput } from "@/components/form/amount-input";
import { DateInput } from "@/components/form/date-input";
import { Field, FormError, SaveButton, Section } from "@/components/form/fields";
import { moveWithKeys } from "@/components/form/form-keys";
import { useLeaveGuard } from "@/components/form/leave-guard";
import { SearchInput } from "@/components/form/search-input";
import {
  CountedProductsDialog,
  countedProductsOf,
  useFocusAfterFailure,
} from "@/components/inventory/counted-products";
import { placesQuery } from "@/components/inventory/places";
import { PartyDialog } from "@/components/parties/party-dialog";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { formatMoney } from "@/lib/amounts";
import { apiErrorMessage, apiErrorStatus, InputError, parseResponse } from "@/lib/api";
import { formatDate, isIsoDate } from "@/lib/dates";
import { CURRENCIES } from "@/lib/parties";
import { METHODS } from "@/lib/payment";
import {
  changeCurrency,
  checkPurchase,
  costChange,
  EMPTY_PURCHASE,
  type FormLine,
  igvTypeOf,
  isCash,
  type LineProduct,
  newLine,
  type PurchaseErrors,
  type PurchaseValues,
  totalsOf,
  valuesOfDraft,
} from "@/lib/purchase-form";
import { DOCUMENT_TYPES, formatPurchase, IGV_LABELS, isDocumentText } from "@/lib/purchases";
import { useSaveKey } from "@/lib/save-key";
import { CONTROL, DATE, Text, Total, TotalField } from "./controls";
import { ProductDialog } from "./product-dialog";
import { canBuy, canBuyIn } from "./purchase-list";
import { type Supplier, SupplierInput } from "./supplier-input";

const NotAllowed = () => (
  <EmptyState title="No puedes registrar compras" description="Pídeselo al dueño o a alguien de almacén." />
);

export function NewPurchase() {
  const { company, session, branch, readOnly } = useWorkspace();
  // Once open it stays, whatever branch is chosen: what was typed must not be lost.
  const [open, setOpen] = useState(false);
  if (!open && branch && !readOnly) setOpen(true);
  return (
    <>
      <BackLink href="/purchases">Compras</BackLink>
      <PageHeader title="Registrar compra" description="Copia el documento de tu proveedor." />
      {!canBuy(session.roles) ? (
        <NotAllowed />
      ) : !company ? (
        <EmptyState title="Primero registra los datos de tu empresa" description="Están en Configuración, Empresa." />
      ) : open ? (
        <PurchaseForm />
      ) : (
        <EmptyState title="No se puede registrar aquí" description={readOnly ?? "Elige una sucursal."} />
      )}
    </>
  );
}

/** Goes on with a draft. */
export function EditPurchase({ id }: { id: string }) {
  const { api, session } = useWorkspace();
  const allowed = canBuy(session.roles);
  const query = useQuery({
    queryKey: ["purchase-draft", id.toLowerCase()],
    queryFn: async () => {
      const { purchase } = await parseResponse(api.purchases[":id"].$get({ param: { id } }));
      const ids = [...new Set(purchase.lines.map(({ productId }) => productId))];
      const found = await Promise.all(
        ids.map(async (id) => (await parseResponse(api.products[":id"].$get({ param: { id } }))).product),
      );
      return { purchase, products: new Map(found.map((product) => [product.id, product])) };
    },
    enabled: allowed,
    // What is typed starts from here: always the latest, and never replaced while typing.
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  return (
    <>
      <BackLink href={`/purchases/${id}`}>Volver a la compra</BackLink>
      <PageHeader title="Continuar borrador" description="Copia el documento de tu proveedor." />
      {allowed ? content() : <NotAllowed />}
    </>
  );

  function content() {
    if ([400, 404].includes(apiErrorStatus(query.error) ?? 0)) {
      return <EmptyState title="No encontramos esta compra" description="Puede que el enlace esté incompleto." />;
    }
    if (!query.data) {
      if (query.isError) return <ErrorState error={query.error} onRetry={query.refetch} />;
      return (
        <div role="status" aria-label="Cargando">
          <Skeleton className="h-96 w-full" />
        </div>
      );
    }
    const { purchase, products } = query.data;
    if (purchase.status !== "draft" || purchase.deletedAt) {
      return <EmptyState title="Ya no es un borrador" description="Una compra registrada no se puede cambiar." />;
    }
    if (!canBuyIn(session, purchase.branchId)) {
      return <EmptyState title="No puedes cambiar este borrador" description="En su sucursal solo puedes consultar." />;
    }
    return <PurchaseForm draft={purchase} products={products} />;
  }
}

type Request = NonNullable<ReturnType<typeof checkPurchase>["request"]>;

const WRONG = "[aria-invalid=true], input:invalid";

function PurchaseForm({
  draft: latest,
  products = new Map(),
}: {
  draft?: Purchase;
  products?: ReadonlyMap<string, LineProduct>;
}) {
  const { api, branch, readOnly } = useWorkspace();
  const client = useQueryClient();
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  // As it was opened: with a newer `updatedAt`, saving would undo what someone else changed meanwhile.
  const [draft] = useState(latest);
  const keyOf = useSaveKey();
  // The same for every attempt of a new one. With another after a lost answer, a draft without a number would be saved twice.
  const [key] = useState(() => crypto.randomUUID());
  const [initial] = useState(() => (draft ? valuesOfDraft(draft, products) : EMPTY_PURCHASE));
  const [values, setValues] = useState(initial);
  const [supplier, setSupplier] = useState<Supplier | null>(draft?.supplier ?? null);
  const [changed, setChanged] = useState(false);
  const [choseCurrency, setChoseCurrency] = useState(draft !== undefined);
  const [dialog, setDialog] = useState<{ kind: "supplier" | "product"; text: string } | null>(null);
  // Nothing is marked as wrong before the first attempt. Each one looks for what is.
  const [attempt, setAttempt] = useState<{
    draft: boolean;
    /** How many lines there were, with a product typed and not chosen. */
    pendingAt: number | null;
  } | null>(null);
  /** The counts of stock that the API asked about, with what was sent. */
  const [asking, setAsking] = useState<{ request: Request; counted: CountedProducts } | null>(null);

  // A draft stays in its branch, whatever one is chosen above.
  const branchId = draft?.branchId ?? branch?.id;
  const blocked = draft ? null : readOnly;
  const places = useQuery(placesQuery(api));
  const branchName = places.data?.branches.find(({ id }) => id === branchId)?.name;
  const warehouses = (places.data?.warehouses ?? []).filter((one) => one.branchId === branchId && one.active);
  const [chosenWarehouse, setChosenWarehouse] = useState(draft?.warehouseId);
  const warehouse =
    warehouses.find(({ id }) => id === chosenWarehouse) ??
    // The one of a draft may be closed. Another one is their choice, not ours.
    (draft ? undefined : (warehouses.find((one) => one.isDefault) ?? warehouses[0]));
  const closed = draft !== undefined && places.data !== undefined && !warehouse;

  const today = toLimaDateString(new Date());
  const day = isIsoDate(values.issueDate) ? values.issueDate : today;
  const igvRates = useQuery({
    queryKey: ["igv-rates", today],
    queryFn: () => parseResponse(api["igv-rates"].$get()),
  });
  const igvRate = igvRates.data?.rates
    .filter(({ validFrom }) => validFrom <= day)
    .reduce<{ validFrom: string; percentage: string } | undefined>(
      (last, one) => (last && last.validFrom >= one.validFrom ? last : one),
      undefined,
    )?.percentage;
  const inDollars = values.currency === "USD";
  const published = useQuery({
    queryKey: ["exchange-rate", day],
    queryFn: () => parseResponse(api["exchange-rates"][":date"].$get({ param: { date: day } })),
    enabled: inDollars && day <= today,
  });
  const rate = values.exchangeRate.replace(",", ".") || published.data?.rate.sell || null;
  const totals = totalsOf(values, igvRate);

  const check = (asDraft: boolean) =>
    checkPurchase(values, {
      draft: asDraft,
      supplierId: supplier?.id ?? null,
      // Before they load, the one of the draft: the API checks it.
      warehouseId: warehouse?.id ?? (places.data ? "" : (chosenWarehouse ?? "")),
      today,
      igvRate,
    });
  const errors: PurchaseErrors = attempt ? check(attempt.draft).errors : {};
  if (attempt?.pendingAt === values.lines.length)
    errors.lines = "Elige un producto de la lista, o borra lo que escribiste.";
  const repeated = useRepeated({ values, supplierId: supplier?.id, ownId: draft?.id });

  const save = useMutation({
    mutationFn: async (json: Request) => {
      if (draft) {
        const body = { ...json, updatedAt: draft.updatedAt };
        return parseResponse(api.purchases[":id"].$put({ param: { id: draft.id }, json: body }, keyOf(body)));
      }
      try {
        return await parseResponse(api.purchases.$post({ json }, { headers: { "Idempotency-Key": key } }));
      } catch (error) {
        // An earlier attempt was saved, its answer was lost, and something changed since.
        if (apiErrorStatus(error) !== 422) throw error;
        throw new InputError("Esta compra ya se guardó con lo que escribiste antes. Búscala en Compras.");
      }
    },
    // Also after an error: it may be saved, with only the answer lost.
    onSettled: () => {
      client.removeQueries({ queryKey: ["list"], type: "inactive" });
      // Stock, costs and debts of any screen. They load again when they are opened.
      client.invalidateQueries({ refetchType: "none" });
    },
  });
  const saving = save.isPending || save.isSuccess;
  const guard = useLeaveGuard(changed && !save.isSuccess);

  function set(next: Partial<PurchaseValues>) {
    setValues((current) => ({ ...current, ...next }));
    setChanged(true);
    if (save.isError) save.reset();
  }
  const setLine = (key: string, next: Partial<FormLine>) =>
    set({ lines: values.lines.map((line) => (line.key === key ? { ...line, ...next } : line)) });

  function chooseSupplier(next: Supplier | null) {
    setSupplier(next);
    // The one it invoices in, while nothing says another.
    const follows = next?.supplierCurrency !== undefined && !choseCurrency && values.lines.length === 0;
    set(follows ? changeCurrency(values, next.supplierCurrency as PurchaseValues["currency"]) : {});
  }

  const search = useRef<HTMLInputElement>(null);
  const [added, setAdded] = useState<{ key: string; registered: boolean } | null>(null);
  function addProduct(product: LineProduct, registered = false) {
    const line = newLine(product);
    set({ lines: [...values.lines, line] });
    setAdded({ key: line.key, registered });
  }
  const askForSupplier = () =>
    setDialog({ kind: "supplier", text: form.current?.querySelector<HTMLInputElement>("#supplierId")?.value ?? "" });
  const askForProduct = () => setDialog({ kind: "product", text: search.current?.value.trim() ?? "" });
  // From the product to its quantity.
  useEffect(() => {
    if (!added) return;
    const focus = () => document.getElementById(`${added.key}.quantity`)?.focus();
    focus();
    if (!added.registered) return;
    // The dialog gives the focus back to what opened it, a moment after it closes.
    // Unless they are already typing in the line.
    const timer = setTimeout(() => document.activeElement?.id.startsWith(added.key) || focus(), 50);
    return () => clearTimeout(timer);
  }, [added]);

  function submit(asDraft: boolean) {
    if (saving || blocked) return;
    // A product that was typed and not chosen would be left out.
    const pendingText = Boolean(search.current?.value.trim());
    setAttempt({ draft: asDraft, pendingAt: pendingText ? values.lines.length : null });
    save.reset();
    const { request } = check(asDraft);
    if (pendingText) return;
    // Nor is a supplier that was typed and not chosen in the values.
    if (!request || form.current?.querySelector("input:invalid")) return;
    send(request);
  }
  function send(request: Request) {
    save.mutate(request, {
      onSuccess: ({ purchase }) => {
        client.setQueryData(["purchase", purchase.id], purchase);
        router.replace(`/purchases/${purchase.id}`);
      },
      onError: (error) => {
        const counted = countedProductsOf(error);
        if (counted) {
          // The day they are asked about: answered after midnight, an empty one would be another, without that count.
          const receivedDate = request.receivedDate ?? toLimaDateString(new Date());
          return setAsking({ request: { ...request, receivedDate }, counted });
        }
        // Without an answer the question stays open: sending the same again never registers it twice.
        if ((apiErrorStatus(error) ?? 500) < 500) setAsking(null);
      },
    });
  }
  // The first one that is wrong, once it is marked.
  useEffect(() => {
    if (attempt) form.current?.querySelector<HTMLElement>(WRONG)?.focus();
  }, [attempt]);
  useFocusAfterFailure(save.error, {
    form,
    // The same button: Enter must not register what was going to be a draft.
    button: attempt?.draft ? "[data-draft]" : "[type=submit]",
    asking: asking !== null,
  });

  const control = (name: string) => ({
    id: name,
    "aria-invalid": errors[name] ? true : undefined,
    "aria-describedby": errors[name] ? `${name}-error` : undefined,
  });
  const field = (name: string, label: string, hint?: string) => ({ label, htmlFor: name, hint, error: errors[name] });
  const rateHint = values.exchangeRate
    ? undefined
    : published.isError
      ? apiErrorMessage(published.error)
      : published.data
        ? (published.data.notice ?? `Venta del ${formatDate(published.data.rate.date)}.`)
        : undefined;

  return (
    <>
      <form
        ref={form}
        noValidate
        onKeyDown={moveWithKeys}
        // Also what is typed in a search and not chosen yet.
        onChange={() => setChanged(true)}
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          submit(false);
        }}
      >
        <fieldset disabled={saving} className="grid min-w-0 gap-4">
          {blocked ? <Notice title="No se puede guardar aquí">{blocked}</Notice> : null}
          <Section title="Documento">
            <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
              <div className="col-span-2">
                <Field {...field("supplierId", "Proveedor")}>
                  <div className="flex gap-2">
                    <div className="min-w-0 flex-1">
                      <SupplierInput
                        {...control("supplierId")}
                        className={CONTROL}
                        autoFocus={!draft}
                        value={supplier}
                        onChange={chooseSupplier}
                        onCreate={(text) => setDialog({ kind: "supplier", text })}
                      />
                    </div>
                    <NewButton label="Nuevo proveedor" onClick={askForSupplier} />
                  </div>
                </Field>
              </div>
              <Field {...field("documentType", "Tipo")}>
                <Select
                  {...control("documentType")}
                  options={DOCUMENT_TYPES}
                  value={values.documentType}
                  onChange={({ target }) => set({ documentType: target.value as PurchaseValues["documentType"] })}
                />
              </Field>
              <div className="grid grid-cols-[2fr_3fr] gap-2">
                <Field {...field("series", "Serie")}>
                  <Text {...control("series")} value={values.series} onText={(series) => set({ series })} />
                </Field>
                <Field {...field("number", "Número")}>
                  <Text {...control("number")} value={values.number} onText={(number) => set({ number })} />
                </Field>
              </div>
              <Field {...field("issueDate", "Fecha de emisión")}>
                <DateInput
                  {...control("issueDate")}
                  className={DATE}
                  value={values.issueDate}
                  onChange={(issueDate) => set({ issueDate })}
                />
              </Field>
              <Field {...field("paymentTermDays", "Días para pagar", "0 es al contado.")}>
                <Text
                  {...control("paymentTermDays")}
                  inputMode="numeric"
                  value={values.paymentTermDays}
                  onText={(paymentTermDays) => set({ paymentTermDays })}
                />
              </Field>
              {isCash(values) ? (
                <>
                  <Field {...field("payment", "Cómo la pagaste")}>
                    <Select
                      {...control("payment")}
                      options={{ "": "Elige uno", ...METHODS, unpaid: "Todavía no la pago" }}
                      value={values.payment}
                      onChange={({ target }) => set({ payment: target.value as PurchaseValues["payment"] })}
                    />
                  </Field>
                  {["", "cash", "unpaid"].includes(values.payment) ? null : (
                    <Field {...field("reference", "N.º de operación (opcional)")}>
                      <Text
                        {...control("reference")}
                        maxLength={100}
                        value={values.reference}
                        onText={(reference) => set({ reference })}
                      />
                    </Field>
                  )}
                </>
              ) : null}
              <Field {...field("currency", "Moneda")}>
                <Select
                  {...control("currency")}
                  options={CURRENCIES}
                  value={values.currency}
                  onChange={({ target }) => {
                    setChoseCurrency(true);
                    set(changeCurrency(values, target.value as PurchaseValues["currency"]));
                  }}
                />
              </Field>
              {inDollars ? (
                <Field {...field("exchangeRate", "Tipo de cambio", rateHint)}>
                  <Text
                    {...control("exchangeRate")}
                    inputMode="decimal"
                    placeholder={published.data?.rate.sell}
                    value={values.exchangeRate}
                    onText={(exchangeRate) => set({ exchangeRate })}
                  />
                </Field>
              ) : null}
              <Field
                {...field(
                  "warehouseId",
                  "Almacén",
                  closed ? "El de este borrador está cerrado: elige otro." : branchName && `Sucursal ${branchName}.`,
                )}
              >
                <Select
                  {...control("warehouseId")}
                  options={Object.fromEntries([
                    ...(warehouse ? [] : [["", "Elige uno"]]),
                    ...warehouses.map(({ id, name }) => [id, name]),
                  ])}
                  value={warehouse?.id ?? ""}
                  onChange={({ target }) => {
                    setChosenWarehouse(target.value);
                    set({});
                  }}
                />
              </Field>
              <Field {...field("receivedDate", "Fecha de ingreso", "Hoy, si la dejas vacía.")}>
                <DateInput
                  {...control("receivedDate")}
                  className={DATE}
                  value={values.receivedDate}
                  onChange={(receivedDate) => set({ receivedDate })}
                />
              </Field>
            </div>
            {places.isError ? <FormError error={places.error} /> : null}
            <p role="status" className="mt-3 text-sm text-warning empty:hidden">
              {repeated ? (
                <>
                  Ya está en otra compra:{" "}
                  <Link href={`/purchases/${repeated.id}`} target="_blank" className="underline underline-offset-4">
                    {formatPurchase(repeated)}
                  </Link>
                  {repeated.status === "draft" ? ", un borrador" : ""}.
                </>
              ) : null}
            </p>
          </Section>

          <Section title="Productos" description="Costos sin IGV, en la moneda del documento.">
            <div className="grid gap-3">
              {values.lines.map((line, index) => (
                <Line
                  key={line.key}
                  index={index}
                  line={line}
                  values={values}
                  errors={errors}
                  warning={costChange(line, { currency: values.currency, rate, paid: totals.paid })}
                  onChange={(next) => setLine(line.key, next)}
                  onRemove={() => {
                    set({ lines: values.lines.filter(({ key }) => key !== line.key) });
                    document.getElementById("lines")?.focus();
                  }}
                />
              ))}
              <Field {...field("lines", "Agregar producto", "Enter en el costo vuelve aquí. Vacío, Enter sigue.")}>
                <div className="flex gap-2">
                  <div className="min-w-0 flex-1">
                    <ProductSearch
                      // Empty again once the product that was missing is registered.
                      key={added?.registered ? added.key : "search"}
                      inputRef={search}
                      error={errors.lines}
                      onChoose={(product) => addProduct(product)}
                      onCreate={askForProduct}
                    />
                  </div>
                  <NewButton label="Nuevo producto" onClick={askForProduct} />
                </div>
              </Field>
            </div>
          </Section>

          <Section title="Totales" description="Compáralos con los del documento antes de registrar.">
            <div className="ml-auto grid max-w-sm gap-2 text-sm">
              <Total label="Importe de los productos">{formatMoney(totals.gross, values.currency)}</Total>
              <TotalField label="Descuento sin IGV" name="discount" error={errors.discount}>
                <AmountInput
                  {...control("discount")}
                  currency={values.currency}
                  placeholder="0.00"
                  className={CONTROL}
                  value={values.discount}
                  onChange={(discount) => set({ discount })}
                />
              </TotalField>
              <Total label="Valor de compra">{formatMoney(totals.base, values.currency)}</Total>
              <TotalField
                label={`IGV${igvRate ? ` (${igvRate.replace(/\.?0+$/, "")}%)` : ""}`}
                name="igv"
                error={errors.igv}
                hint="Cámbialo solo si el documento dice otro por unos céntimos."
              >
                <AmountInput
                  {...control("igv")}
                  currency={values.currency}
                  placeholder={totals.calculatedIgv ?? "—"}
                  className={CONTROL}
                  value={values.igv}
                  onChange={(igv) => set({ igv })}
                />
              </TotalField>
              <div className="flex justify-between gap-4 border-t pt-2 font-semibold text-base">
                <span>Total</span>
                <output aria-label="Total" className="tabular-nums">
                  {totals.total ? formatMoney(totals.total, values.currency) : "—"}
                </output>
              </div>
            </div>
          </Section>

          {igvRates.isError ? <FormError error={igvRates.error} /> : null}
          {asking ? null : <FormError error={save.error} />}
          <div className="flex flex-wrap items-center gap-3">
            <SaveButton pending={saving && !attempt?.draft}>Registrar compra</SaveButton>
            <Button
              type="button"
              variant="outline"
              size="lg"
              className={CONTROL}
              data-draft
              disabled={saving}
              onClick={() => submit(true)}
            >
              {saving && attempt?.draft ? <Loader2Icon className="animate-spin" aria-hidden /> : null}
              Guardar borrador
            </Button>
            <p className="text-muted-foreground text-sm">
              {isCash(values) && values.payment && values.payment !== "unpaid"
                ? "Al registrarla ingresa el stock y queda pagada. Después ya no se cambia, y para anularla primero el dueño anula el pago."
                : "Al registrarla ingresa el stock y se genera la deuda. Después ya no se cambia, solo se anula."}
            </p>
          </div>
        </fieldset>
        {guard.dialog}
      </form>
      {/* Out of the form: what is sent or typed in them would reach it. */}
      {dialog?.kind === "supplier" ? (
        <PartyDialog
          kind="supplier"
          docNumber={/^\d{11}$/.test(dialog.text) ? dialog.text : undefined}
          onClose={() => setDialog(null)}
          onDone={(party) => {
            setDialog(null);
            chooseSupplier(party);
          }}
        />
      ) : null}
      {asking ? (
        <CountedProductsDialog
          counted={asking.counted}
          question="¿Ya habían llegado cuando los contaron?"
          pending={saving}
          error={countedProductsOf(save.error) ? null : save.error}
          submitLabel="Registrar"
          onClose={() => {
            setAsking(null);
            save.reset();
          }}
          onAnswer={(answer) => send({ ...asking.request, ...answer })}
        />
      ) : null}
      {dialog?.kind === "product" ? (
        <ProductDialog
          name={dialog.text}
          onClose={() => {
            setDialog(null);
            // They may have registered it without knowing: the next search asks again.
            client.invalidateQueries({ queryKey: ["search"] });
          }}
          onDone={(product) => {
            setDialog(null);
            addProduct(product, true);
          }}
        />
      ) : null}
    </>
  );
}

/** Another purchase or draft with the same document, to say it before everything is typed. */
function useRepeated({
  values: { documentType, series, number },
  supplierId,
  ownId,
}: {
  values: PurchaseValues;
  supplierId: string | undefined;
  ownId: string | undefined;
}) {
  const { api } = useWorkspace();
  const typed = [series.trim(), number.trim()].filter(Boolean).join("-");
  const [code, setCode] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setCode(typed), 400);
    return () => clearTimeout(timer);
  }, [typed]);
  const own = {
    series: supplierSeriesSchema.safeParse(series).data ?? null,
    number: supplierNumberSchema.safeParse(number).data,
  };
  const ready = Boolean(supplierId && number.trim()) && (documentType === "other" || series.trim() !== "");
  const { data } = useQuery({
    queryKey: ["purchase-document", supplierId, code],
    queryFn: () => parseResponse(api.purchases.$get({ query: { supplierId, number: code } })),
    enabled: ready && code === typed && isDocumentText(code),
    staleTime: 0,
  });
  if (!ready || code !== typed) return undefined;
  return data?.purchases.find(
    (one) =>
      one.documentType === documentType &&
      one.status !== "void" &&
      one.id !== ownId &&
      one.series === own.series &&
      one.number === own.number,
  );
}

/** Finds a product by any of its codes or words. A scanner's Enter takes it by its code. */
function ProductSearch({
  inputRef,
  error,
  onChoose,
  onCreate,
}: {
  inputRef: Ref<HTMLInputElement>;
  error: string | undefined;
  onChoose: (product: Product) => void;
  onCreate: () => void;
}) {
  const { api } = useWorkspace();
  return (
    <SearchInput<Product>
      id="lines"
      inputRef={inputRef}
      invalid={error !== undefined}
      describedBy={error && "lines-error"}
      placeholder="Código o descripción"
      queryKey={["purchase-product"]}
      search={async (q) => (await parseResponse(api.products.$get({ query: { q, pageSize: "20" } }))).products}
      itemKey={({ id }) => id}
      itemLabel={({ name }) => name}
      renderItem={({ code, name, sku, unit }) => (
        <span className="min-w-0">
          <span className="line-clamp-2">{name}</span>
          <span className="block text-muted-foreground text-xs tabular-nums">
            {[code, sku, unit.name].filter(Boolean).join(" · ")}
          </span>
        </span>
      )}
      isExact={({ code, sku, barcode, previousCode }, text) =>
        [code, sku, barcode, previousCode].some((own) => own?.toLowerCase() === text.toLowerCase())
      }
      onChoose={onChoose}
      onCreate={onCreate}
      none="Ningún producto coincide."
    />
  );
}

function Line({
  index,
  line,
  values,
  errors,
  warning,
  onChange,
  onRemove,
}: {
  index: number;
  line: FormLine;
  values: PurchaseValues;
  errors: PurchaseErrors;
  warning: string | null;
  onChange: (next: Partial<FormLine>) => void;
  onRemove: () => void;
}) {
  const { key, product, quantity, unitCost } = line;
  const { gross } = totalsOf({ ...values, lines: [line], discount: "", igv: "" }, "0");
  const control = (name: string) => ({
    id: `${key}.${name}`,
    "aria-invalid": errors[`${key}.${name}`] ? true : undefined,
    "aria-describedby": errors[`${key}.${name}`] ? `${key}.${name}-error` : undefined,
  });
  const field = (name: string, label: string) => ({
    label,
    htmlFor: `${key}.${name}`,
    error: errors[`${key}.${name}`],
  });
  // Straight to the next product. The IGV is almost always the one of the product.
  const toNext = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.ctrlKey || event.metaKey || event.repeat || event.nativeEvent.isComposing)
      return;
    event.preventDefault();
    document.getElementById("lines")?.focus();
  };
  return (
    <fieldset
      aria-label={`${index + 1}. ${product.name}`}
      className="grid min-w-0 grid-cols-[1fr_1fr_1fr_auto] items-start gap-x-3 gap-y-2 border-b pb-3 lg:grid-cols-[minmax(0,1fr)_7rem_9rem_8rem_8rem_auto]"
    >
      <div className="col-span-full min-w-0 text-sm lg:col-span-1">
        <p className="wrap-anywhere font-medium">
          {index + 1}. {product.name}
        </p>
        <p className="text-muted-foreground tabular-nums">
          {product.code} · {product.unit.name}
        </p>
        {warning ? (
          <p role="status" className="mt-1 text-warning">
            {warning}
          </p>
        ) : null}
      </div>
      <Field {...field("quantity", "Cantidad")}>
        <AmountInput
          {...control("quantity")}
          kind="quantity"
          className={CONTROL}
          value={quantity}
          onChange={(quantity) => onChange({ quantity })}
        />
      </Field>
      <Field {...field("unitCost", "Costo unitario")}>
        <AmountInput
          {...control("unitCost")}
          kind="price"
          currency={values.currency}
          className={CONTROL}
          value={unitCost}
          onKeyDown={toNext}
          onChange={(unitCost) => onChange({ unitCost })}
        />
      </Field>
      <Field {...field("igvType", "IGV")}>
        <Select
          {...control("igvType")}
          options={IGV_LABELS}
          value={igvTypeOf(line, values.documentType)}
          onChange={({ target }) => onChange({ igvType: target.value as FormLine["igvType"] })}
        />
      </Field>
      <div className="col-start-1 row-start-3 text-sm lg:col-start-auto lg:row-start-auto">
        <p className="font-medium lg:text-right">Importe</p>
        <p className="tabular-nums lg:mt-3 lg:text-right">{formatMoney(gross, values.currency)}</p>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-lg"
        className="col-start-4 row-start-2 mt-6 text-muted-foreground lg:col-start-auto lg:row-start-auto"
        aria-label={`Quitar ${product.name}`}
        onClick={onRemove}
      >
        <Trash2Icon />
      </Button>
    </fieldset>
  );
}

const NewButton = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <Button
    type="button"
    variant="outline"
    size="lg"
    className={CONTROL}
    aria-label={label}
    title={label}
    onClick={onClick}
  >
    <PlusIcon /> Nuevo
  </Button>
);

const Select = ({
  options,
  ...props
}: { options: Record<string, string> } & Omit<ComponentProps<"select">, "size">) => (
  <NativeSelect className="h-11 w-full lg:h-9" {...props}>
    {Object.entries(options).map(([value, label]) => (
      <NativeSelectOption key={value} value={value}>
        {label}
      </NativeSelectOption>
    ))}
  </NativeSelect>
);
