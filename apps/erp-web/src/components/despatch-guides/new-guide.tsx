"use client";

import { useQuery } from "@tanstack/react-query";
import type { IssueDespatchGuideRequest, IssueDespatchGuideResponse } from "@ticketya/erp-api/schemas/despatch-guides";
import type { Party } from "@ticketya/erp-api/schemas/parties";
import type { SalesDocument } from "@ticketya/erp-api/schemas/sales-documents";
import { toLimaDateString } from "@ticketya/shared";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { BackLink, EmptyState, ErrorState, PageHeader } from "@/components/common";
import { DistrictInput } from "@/components/form/district-input";
import { Field, Section } from "@/components/form/fields";
import { useLeaveGuard } from "@/components/form/leave-guard";
import { type Places, placesQuery } from "@/components/inventory/places";
import { Choice } from "@/components/sales/choice";
import { CustomerPicker } from "@/components/sales/customer-picker";
import { useWorkspace } from "@/components/shell/workspace";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { parseResponse } from "@/lib/api";
import { canIssueGuides, GUIDES_PATH } from "@/lib/despatch-guides";
import { documentNumber } from "@/lib/document-status";
import {
  checkGuide,
  destinationOf,
  emptyGuide,
  type GuideDraft,
  guideOf,
  hasFreeGoods,
  originOf,
  placesOf,
  REASONS,
  type SoldLine,
  YES_NO,
} from "@/lib/guide-form";
import { formatAddress, formatDocument } from "@/lib/parties";
import { CarriageFields } from "./carriage-fields";
import { GuideLines } from "./guide-lines";
import { IssuedGuide, IssueGuide, Row, useIssuing } from "./issuing";
import { savedTransport, useTransport } from "./queries";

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
    if (issued) {
      return (
        <IssuedGuide guide={issued.guide} shortages={issued.shortages}>
          <Button size="lg" className="h-11" onClick={() => setIssued(null)}>
            Emitir otra
          </Button>
          <Link href={GUIDES_PATH} className={buttonVariants({ variant: "outline", size: "lg", className: "h-11" })}>
            Ir a Guías
          </Link>
        </IssuedGuide>
      );
    }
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

export function GuideForm({
  company,
  places: { branches, warehouses },
  readOnly,
  branch,
  sale,
  onIssued,
}: {
  company: Parameters<typeof originOf>[0];
  places: Places;
  readOnly: string | null;
  branch: { id: string; name: string } | null;
  /** The factura or boleta whose goods travel, and what is left to send of it. */
  sale?: { document: SalesDocument; lines: SoldLine[]; customer: Party | null };
  onIssued: (answer: IssueDespatchGuideResponse) => void;
}) {
  const { api, session } = useWorkspace();
  const today = toLimaDateString(new Date());
  const form = useRef<HTMLDivElement>(null);
  const transport = useTransport();
  const [draft, setDraft] = useState<GuideDraft>(() =>
    sale ? guideOf(sale.document, sale.lines, sale.customer, today) : emptyGuide(today),
  );
  const [changed, setChanged] = useState(false);
  // Nothing is marked as wrong before the first attempt. Each one looks for what is.
  const [attempts, setAttempts] = useState(0);
  const [searching, setSearching] = useState(false);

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
      transport: savedTransport(transport),
      today,
      roles: session.roles,
    });
  const errors = attempts > 0 ? check().errors : {};

  const issuing = useIssuing(
    async (json: IssueDespatchGuideRequest, headers) => parseResponse(api["despatch-guides"].$post({ json }, headers)),
    onIssued,
  );
  const guard = useLeaveGuard(changed && !issuing.isSuccess);

  const here = branches.find(({ id }) => id === branch?.id);
  const origin = here && originOf(company, here);
  const noOrigin = origin && !(origin.address && origin.ubigeo);
  const warehouse = warehouses.find((row) => row.branchId === here?.id && row.isDefault);

  function set(changes: Partial<GuideDraft>) {
    setDraft((current) => ({ ...current, ...changes }));
    setChanged(true);
    issuing.clearError();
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
    issuing.setReviewing({ branchId: here.id, ...request });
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
      <fieldset disabled={issuing.isPending} className="grid min-w-0 gap-4">
        {sale ? null : (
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
                    className={
                      errors.leaves ? "mt-1.5 text-destructive text-xs" : "mt-1.5 text-muted-foreground text-xs"
                    }
                  >
                    {errors.leaves ?? "Elige que no si ya los descontaste, por ejemplo con un ajuste."}
                  </p>
                </div>
              ) : (
                <p className="text-muted-foreground text-sm">
                  Sus productos ya salieron del stock con esa venta, así que esta guía no los descuenta. Si tiene
                  factura o boleta, ábrela en Ventas y emite la guía desde ahí.
                </p>
              )}
            </div>
          </Section>
        )}

        <Section title="Destinatario">
          {sale?.customer ? (
            <div className="text-sm">
              <p className="font-medium text-base">{sale.customer.name}</p>
              <p className="text-muted-foreground tabular-nums">{formatDocument(sale.customer)}</p>
            </div>
          ) : (
            <CustomerPicker
              customer={draft.recipient && (recipient.data ?? draft.recipient)}
              optional={false}
              anyone={draft.reason === "other"}
              error={errors.recipient}
              // Of someone else, the address goes too; one typed before choosing anybody stays.
              onChange={(party) => set({ recipient: party, ...(draft.recipient && { destination: null }) })}
            />
          )}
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

        <Section
          title="Productos"
          description={
            sale && hasFreeGoods(sale.document)
              ? "También vendiste productos que no están en tu catálogo. Si viajan, agrégalos como línea libre."
              : undefined
          }
        >
          <GuideLines
            ofDocument={sale !== undefined}
            lines={draft.lines}
            errors={errors}
            warehouseId={draft.reason === "other" && draft.leaves === "yes" ? (warehouse?.id ?? null) : null}
            onBusy={setSearching}
            onChange={(change) => {
              setDraft((current) => ({ ...current, lines: change(current.lines) }));
              setChanged(true);
              issuing.clearError();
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
            issuing.clearError();
          }}
        />
      </fieldset>
      <IssueGuide
        issuing={issuing}
        errors={errors}
        disabled={searching || !here || Boolean(noOrigin)}
        readOnly={readOnly}
        onReview={review}
      >
        {({ reason, branchId, destination: arrival, lines }) => (
          <>
            <Row label="Motivo">
              {sale
                ? `Venta, ${documentNumber(sale.document)}`
                : reason.kind === "other"
                  ? reason.description
                  : REASONS.register}
            </Row>
            <Row label="Destinatario">{draft.recipient?.name}</Row>
            <Row label="Sale de">{branches.find(({ id }) => id === branchId)?.name}</Row>
            <Row label="Llega a">{formatAddress(arrival)}</Row>
            <Row label="Productos">{lines.length === 1 ? "1 línea" : `${lines.length} líneas`}</Row>
            <Row label="Stock">{reason.movesStock ? "Sale con esta guía" : "No cambia: ya salió"}</Row>
          </>
        )}
      </IssueGuide>
      {guard.dialog}
    </div>
  );
}
