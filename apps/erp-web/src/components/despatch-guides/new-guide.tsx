"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { IssueDespatchGuideRequest, IssueDespatchGuideResponse } from "@ticketya/erp-api/schemas/despatch-guides";
import { toLimaDateString } from "@ticketya/shared";
import { CircleCheckIcon } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { BackLink, EmptyState, ErrorState, PageHeader } from "@/components/common";
import { DistrictInput } from "@/components/form/district-input";
import { Field, FormDialog, FormError, Section } from "@/components/form/fields";
import { useLeaveGuard } from "@/components/form/leave-guard";
import { type Places, placesQuery } from "@/components/inventory/places";
import { refreshStock } from "@/components/inventory/refresh-stock";
import { Choice } from "@/components/sales/choice";
import { CustomerPicker } from "@/components/sales/customer-picker";
import { useWorkspace } from "@/components/shell/workspace";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { apiErrorStatus, InputError, parseResponse } from "@/lib/api";
import { formatDate } from "@/lib/dates";
import { canIssueGuides, GUIDES_PATH } from "@/lib/despatch-guides";
import {
  checkGuide,
  describeTransport,
  destinationOf,
  emptyGuide,
  type GuideDraft,
  originOf,
  placesOf,
  REASONS,
  YES_NO,
} from "@/lib/guide-form";
import { formatAddress } from "@/lib/parties";
import { formatQuantity } from "@/lib/stock";
import { CarriageFields } from "./carriage-fields";
import { GuideLines } from "./guide-lines";
import { useTransport } from "./queries";

/** Issues a sender's guide: what must go with the goods on the road. */
export function NewGuide() {
  const { api, company, session, readOnly, branch } = useWorkspace();
  const places = useQuery(placesQuery(api));
  const [issued, setIssued] = useState<IssueDespatchGuideResponse | null>(null);
  return (
    <>
      <BackLink href={GUIDES_PATH}>Guías</BackLink>
      <PageHeader title="Emitir guía" description="La guía de remisión que acompaña a tus productos en el camino." />
      {content()}
    </>
  );

  function content() {
    // What already happened comes first, whatever the user may do now.
    if (issued) return <IssuedGuide answer={issued} onAnother={() => setIssued(null)} />;
    if (!company) {
      return (
        <EmptyState
          title="Primero registra tu empresa"
          description="Sus datos van en cada guía."
          action={
            <Link href="/settings/company" className={buttonVariants({ variant: "outline", size: "lg" })}>
              Ir a Empresa
            </Link>
          }
        />
      );
    }
    if (!canIssueGuides(session.roles)) {
      return <EmptyState title="Tu rol no emite guías" description="Pídele al dueño el rol de ventas o de almacén." />;
    }
    if (!places.data) {
      if (places.isError) return <ErrorState error={places.error} onRetry={places.refetch} />;
      return <Skeleton className="h-64 w-full" role="status" aria-label="Cargando" />;
    }
    return (
      <GuideForm company={company} places={places.data} readOnly={readOnly} branch={branch} onIssued={setIssued} />
    );
  }
}

function GuideForm({
  company,
  places: { branches, warehouses },
  readOnly,
  branch,
  onIssued,
}: {
  company: Parameters<typeof originOf>[0];
  places: Places;
  readOnly: string | null;
  branch: { id: string; name: string } | null;
  onIssued: (answer: IssueDespatchGuideResponse) => void;
}) {
  const { api, session } = useWorkspace();
  const client = useQueryClient();
  const today = toLimaDateString(new Date());
  const form = useRef<HTMLDivElement>(null);
  const transport = useTransport();
  const [draft, setDraft] = useState<GuideDraft>(() => emptyGuide(today));
  const [changed, setChanged] = useState(false);
  // Nothing is marked as wrong before the first attempt. Each one looks for what is.
  const [attempts, setAttempts] = useState(0);
  const [reviewing, setReviewing] = useState<IssueDespatchGuideRequest | null>(null);
  const [searching, setSearching] = useState(false);
  // The same for every attempt: after a lost answer, the guide may be issued.
  const [key] = useState(() => crypto.randomUUID());

  const recipientId = draft.recipient?.id ?? "";
  // As it is now, with where it receives goods.
  const recipient = useQuery({
    queryKey: ["party", recipientId],
    queryFn: async () => (await parseResponse(api.parties[":id"].$get({ param: { id: recipientId } }))).party,
    enabled: recipientId !== "",
  });
  const known = placesOf(recipient.data);
  const destination = destinationOf(draft, known);
  const check = () =>
    checkGuide(draft, {
      places: known,
      transport: {
        drivers: transport.drivers.data ?? [],
        vehicles: transport.vehicles.data ?? [],
        carriers: transport.carriers.data ?? [],
      },
      today,
      roles: session.roles,
    });
  const errors = attempts > 0 ? check().errors : {};

  // An answer was lost. It stays though the error goes: with another form, it could be a second guide.
  const [unsure, setUnsure] = useState(false);
  const issue = useMutation({
    mutationFn: async (json: IssueDespatchGuideRequest) => {
      try {
        return await parseResponse(api["despatch-guides"].$post({ json }, { headers: { "Idempotency-Key": key } }));
      } catch (error) {
        // An earlier attempt was issued, its answer was lost, and something changed since.
        if (apiErrorStatus(error) !== 422) throw error;
        throw new InputError("Esta guía ya se emitió con lo que escribiste antes. Búscala en Guías.");
      }
    },
    onSuccess: onIssued,
    onError: (error) => {
      if ((apiErrorStatus(error) ?? 500) >= 500) setUnsure(true);
    },
    // Also after an error: it may be issued, with only the answer lost.
    onSettled: () => refreshStock(client),
  });
  const guard = useLeaveGuard(changed && !issue.isSuccess);

  const here = branches.find(({ id }) => id === branch?.id);
  const origin = here && originOf(company, here);
  const noOrigin = origin && !(origin.address && origin.ubigeo);
  const warehouse = warehouses.find((row) => row.branchId === here?.id && row.isDefault);

  function set(changes: Partial<GuideDraft>) {
    setDraft((current) => ({ ...current, ...changes }));
    setChanged(true);
    if (issue.isError) issue.reset();
  }
  // The first one that is wrong, once it is marked.
  useEffect(() => {
    if (attempts > 0) form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
  }, [attempts]);

  function review() {
    setAttempts((count) => count + 1);
    const { request } = check();
    // A district half typed keeps the previous one: its field says so.
    if (!request || !here || form.current?.querySelector(":invalid")) return;
    setReviewing({ branchId: here.id, ...request });
  }

  const control = (name: string) => ({
    id: name,
    "aria-invalid": errors[name] ? true : undefined,
    "aria-describedby": errors[name] ? `${name}-error` : undefined,
  });
  const chosen = known.findIndex(
    ({ address, ubigeo }) => address === destination.address && ubigeo === destination.ubigeo,
  );

  return (
    <div ref={form} className="grid gap-4">
      <fieldset disabled={issue.isPending} className="grid min-w-0 gap-4">
        <Section title="Motivo">
          <div className="grid gap-4">
            <Choice
              legend="¿Por qué se trasladan?"
              name="guide-reason"
              options={REASONS}
              value={draft.reason}
              onChange={(reason) => set({ reason })}
            />
            {draft.reason === "other" ? (
              <Field
                label="Motivo"
                htmlFor="reasonText"
                error={errors.reasonText}
                hint="Por ejemplo: «Para reparar». Entre tus sucursales, regístralo en Traslados."
              >
                <Input
                  {...control("reasonText")}
                  autoComplete="off"
                  maxLength={100}
                  className="h-11 lg:h-9"
                  value={draft.reasonText}
                  onChange={(event) => set({ reasonText: event.target.value })}
                />
              </Field>
            ) : null}
            {draft.reason === "other" ? (
              <div>
                <Choice
                  legend="¿Los productos salen del stock con esta guía?"
                  name="leaves"
                  options={YES_NO}
                  value={draft.leaves || null}
                  invalid={Boolean(errors.leaves)}
                  describedBy="leaves-hint"
                  onChange={(leaves) => set({ leaves })}
                />
                <p
                  id="leaves-hint"
                  role={errors.leaves ? "alert" : undefined}
                  className={errors.leaves ? "mt-1.5 text-destructive text-xs" : "mt-1.5 text-muted-foreground text-xs"}
                >
                  {errors.leaves ?? "Elige que no si ya los descontaste, por ejemplo con un ajuste."}
                </p>
              </div>
            ) : (
              <p className="text-muted-foreground text-sm">
                Sus productos ya salieron del stock con esa venta, así que esta guía no los descuenta.
              </p>
            )}
          </div>
        </Section>

        <Section title="Destinatario">
          <CustomerPicker
            customer={draft.recipient && (recipient.data ?? draft.recipient)}
            optional={false}
            anyone={draft.reason === "other"}
            error={errors.recipient}
            // Of someone else, the address goes too; one typed before choosing anybody stays.
            onChange={(party) => set({ recipient: party, ...(draft.recipient && { destination: null }) })}
          />
        </Section>

        <Section title="Recorrido">
          <div className="grid gap-4">
            <div className="text-sm">
              <p className="font-medium">Sale de</p>
              <p className="text-muted-foreground">
                {here ? [here.name, origin && formatAddress(origin)].filter(Boolean).join(" · ") : "—"}
              </p>
              {noOrigin ? (
                <p role="alert" className="mt-1 text-destructive">
                  {origin?.ofCompany
                    ? "Falta el ubigeo de tu empresa. El dueño lo completa en Configuración, Empresa."
                    : "Falta la dirección o el ubigeo de esta sucursal. El dueño los completa en Configuración, Sucursales."}
                </p>
              ) : null}
            </div>
            {recipient.isError ? <ErrorState error={recipient.error} onRetry={recipient.refetch} /> : null}
            {known.length > 1 ? (
              <Field label="Direcciones del destinatario" htmlFor="known-place">
                <NativeSelect
                  id="known-place"
                  className="h-11 w-full lg:h-9"
                  value={chosen < 0 ? "" : String(chosen)}
                  onChange={(event) => {
                    const place = known[Number(event.target.value)];
                    if (event.target.value && place) {
                      set({ destination: { address: place.address, ubigeo: place.ubigeo } });
                    }
                  }}
                >
                  <NativeSelectOption value="">Elige una o escribe otra</NativeSelectOption>
                  {known.map((place, index) => (
                    <NativeSelectOption key={place.id} value={String(index)}>
                      {place.label === place.address ? formatAddress(place) : `${place.label}: ${formatAddress(place)}`}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            ) : null}
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Llega a" htmlFor="address" error={errors.address}>
                <Input
                  {...control("address")}
                  autoComplete="off"
                  placeholder="Dirección"
                  maxLength={500}
                  className="h-11 lg:h-9"
                  value={destination.address}
                  onChange={(event) => set({ destination: { ...destination, address: event.target.value } })}
                />
              </Field>
              <Field label="Distrito" htmlFor="ubigeo" error={errors.ubigeo}>
                <DistrictInput
                  {...control("ubigeo")}
                  className="h-11 lg:h-9"
                  value={destination.ubigeo}
                  onChange={(ubigeo) => set({ destination: { ...destination, ubigeo } })}
                />
              </Field>
            </div>
          </div>
        </Section>

        <Section title="Productos">
          <GuideLines
            lines={draft.lines}
            errors={errors}
            warehouseId={draft.reason === "other" && draft.leaves === "yes" ? (warehouse?.id ?? null) : null}
            onBusy={setSearching}
            onChange={(change) => {
              setDraft((current) => ({ ...current, lines: change(current.lines) }));
              setChanged(true);
              if (issue.isError) issue.reset();
            }}
          />
        </Section>

        <CarriageFields
          draft={draft.carriage}
          errors={errors}
          transport={transport}
          onChange={(changes) => {
            setDraft((current) => ({ ...current, carriage: { ...current.carriage, ...changes } }));
            setChanged(true);
            if (issue.isError) issue.reset();
          }}
        />
      </fieldset>
      {unsure && !issue.isPending ? (
        <p role="alert" className="text-sm text-warning">
          Puede que la guía sí se haya emitido. Vuelve a emitirla desde aquí: nunca saldrán dos. Si sales de esta
          pantalla, búscala en Guías antes de hacer otra.
        </p>
      ) : null}
      {reviewing ? null : <FormError error={issue.error} />}
      {Object.keys(errors).length > 0 ? (
        <p role="alert" className="text-destructive text-sm">
          Revisa lo que está marcado en rojo.
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          size="lg"
          className="h-11"
          onClick={review}
          disabled={issue.isPending || searching || readOnly !== null || !here || Boolean(noOrigin)}
        >
          Revisar y emitir
        </Button>
        <p className={readOnly ? "text-sm text-warning" : "text-muted-foreground text-sm"}>
          {readOnly ?? "Todavía no se emite: primero verás un resumen."}
        </p>
      </div>
      {reviewing ? (
        <FormDialog
          title="¿Emitir esta guía?"
          description="Una vez emitida no se puede editar ni borrar."
          submitLabel="Emitir guía"
          pending={issue.isPending}
          error={issue.error}
          onClose={() => setReviewing(null)}
          onSubmit={() => issue.mutate(reviewing)}
        >
          <dl className="grid gap-1.5 text-sm">
            <Row label="Motivo">
              {reviewing.reason.kind === "other" ? reviewing.reason.description : REASONS.register}
            </Row>
            <Row label="Destinatario">{draft.recipient?.name}</Row>
            <Row label="Sale de">{branches.find(({ id }) => id === reviewing.branchId)?.name}</Row>
            <Row label="Llega a">{formatAddress(reviewing.destination)}</Row>
            <Row label="Productos">{reviewing.lines.length === 1 ? "1 línea" : `${reviewing.lines.length} líneas`}</Row>
            <Row label="Stock">{reviewing.reason.movesStock ? "Sale con esta guía" : "No cambia: ya salió"}</Row>
            <Row label="Fecha">{formatDate(reviewing.transportDate)}</Row>
            <Row label="Lo lleva">{describeTransport(reviewing.transport)}</Row>
            <Row label="Peso">
              {formatQuantity(reviewing.grossWeight.value)} kg,{" "}
              {reviewing.packages === 1 ? "1 bulto" : `${reviewing.packages} bultos`}
            </Row>
          </dl>
        </FormDialog>
      ) : null}
      {guard.dialog}
    </div>
  );
}

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex justify-between gap-4">
    <dt className="shrink-0 text-muted-foreground">{label}</dt>
    <dd className="min-w-0 break-words text-right">{children}</dd>
  </div>
);

/** What was issued, and what the user must know about it. */
function IssuedGuide({
  answer: { guide, shortages },
  onAnother,
}: {
  answer: IssueDespatchGuideResponse;
  onAnother: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  // The form is gone, and with it the focus.
  useEffect(() => heading.current?.focus(), []);
  const nameOf = (productId: string) =>
    guide.lines.find((line) => line.productId === productId)?.description ?? "Un producto";
  return (
    <section aria-label="Guía emitida" className="max-w-xl rounded-xl border bg-card p-6 shadow-sm">
      <CircleCheckIcon className="size-10 text-success" aria-hidden />
      <h2 ref={heading} tabIndex={-1} className="mt-3 font-semibold text-xl outline-none">
        Guía{" "}
        <span className="tabular-nums">
          {guide.series}-{guide.number}
        </span>{" "}
        emitida
      </h2>
      <p className="mt-1 text-sm">
        Para {guide.recipient.name}, en {formatAddress(guide.destination)}.
      </p>
      <p className="mt-4 rounded-lg bg-warning/15 px-3 py-2 text-sm text-warning">
        Falta que SUNAT la acepte. Los productos solo pueden salir a la calle cuando la acepte.
      </p>
      {shortages.length > 0 ? (
        <ul className="mt-2 grid gap-1 rounded-lg bg-warning/15 px-3 py-2 text-sm text-warning">
          {shortages.map(({ productId, warehouseId, balance }) => (
            <li key={`${productId} ${warehouseId}`}>
              {nameOf(productId)}: el stock quedó en {formatQuantity(balance)}.
            </li>
          ))}
        </ul>
      ) : null}
      <div className="mt-6 flex flex-wrap gap-2">
        <Button size="lg" className="h-11" onClick={onAnother}>
          Emitir otra
        </Button>
        <Link
          href={`${GUIDES_PATH}/${guide.id}`}
          className={buttonVariants({ variant: "outline", size: "lg", className: "h-11" })}
        >
          Ver la guía
        </Link>
      </div>
    </section>
  );
}
