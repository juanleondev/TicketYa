"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { DespatchGuide, TransferGuideRequest } from "@ticketya/erp-api/schemas/despatch-guides";
import type { TransferDetail } from "@ticketya/erp-api/schemas/stock-transfers";
import { toLimaDateString } from "@ticketya/shared";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { BackLink, EmptyState, ErrorState, PageHeader } from "@/components/common";
import { Section } from "@/components/form/fields";
import { useLeaveGuard } from "@/components/form/leave-guard";
import { useWorkspace } from "@/components/shell/workspace";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { apiErrorStatus, parseResponse } from "@/lib/api";
import { type CarriageDraft, checkCarriage, emptyCarriage } from "@/lib/guide-form";
import { formatQuantity } from "@/lib/stock";
import { canMoveStock, lacksGuide } from "@/lib/transfers";
import { CarriageFields } from "./carriage-fields";
import { IssuedGuide, IssueGuide, Row, useIssuing } from "./issuing";
import { savedTransport, useTransport } from "./queries";

/** Issues the guide of a transfer that is on its way to another branch. */
export function TransferGuide({ id }: { id: string }) {
  const { api, session } = useWorkspace();
  const client = useQueryClient();
  const isId = z.uuid().safeParse(id).success;
  const [issued, setIssued] = useState<DespatchGuide | null>(null);
  const query = useQuery({
    queryKey: ["transfer", id.toLowerCase()],
    queryFn: async () => (await parseResponse(api["stock-transfers"][":id"].$get({ param: { id } }))).transfer,
    enabled: isId,
  });
  const back = `/inventory/transfers/${id}`;
  return (
    <>
      <BackLink href={back}>Volver al traslado</BackLink>
      <PageHeader
        title="Emitir guía"
        description={
          query.data ? `Del traslado N.º ${query.data.number}` : "La guía de remisión de un traslado entre sucursales."
        }
      />
      {content()}
    </>
  );

  function content() {
    if (issued) {
      return (
        <IssuedGuide guide={issued}>
          <Link href={back} className={buttonVariants({ size: "lg", className: "h-11" })}>
            Volver al traslado
          </Link>
        </IssuedGuide>
      );
    }
    if (!canMoveStock(session.roles)) {
      return <EmptyState title="Solo el almacén emite la guía de un traslado" description="Pídeselo." />;
    }
    if (!isId || apiErrorStatus(query.error) === 404) {
      return <EmptyState title="No encontramos este traslado" description="Puede que sea de sucursales que no ves." />;
    }
    if (!query.data) {
      if (query.isError) return <ErrorState error={query.error} onRetry={query.refetch} />;
      return <Skeleton className="h-64 w-full" role="status" aria-label="Cargando" />;
    }
    return (
      <TransferGuideForm
        transfer={query.data}
        onIssued={(guide) => {
          setIssued(guide);
          void client.invalidateQueries({ queryKey: ["transfer"] });
        }}
      />
    );
  }
}

function TransferGuideForm({
  transfer,
  onIssued,
}: {
  transfer: TransferDetail;
  onIssued: (guide: DespatchGuide) => void;
}) {
  const { api, branch, readOnly } = useWorkspace();
  const { id, from, to, lines } = transfer;
  const today = toLimaDateString(new Date());
  const form = useRef<HTMLDivElement>(null);
  const transport = useTransport();
  const [draft, setDraft] = useState<CarriageDraft>(() => emptyCarriage(today));
  const [changed, setChanged] = useState(false);
  // Nothing is marked as wrong before the first attempt. Each one looks for what is.
  const [attempts, setAttempts] = useState(0);
  const check = () => checkCarriage(draft, savedTransport(transport), today);
  const errors = attempts > 0 ? check().errors : {};
  const issuing = useIssuing(
    async (json: TransferGuideRequest, headers) =>
      (await parseResponse(api["stock-transfers"][":id"].guide.$post({ param: { id }, json }, headers))).guide,
    onIssued,
  );
  // An attempt whose answer was lost may be the guide it has now: trying again shows it.
  const nothingToIssue = !lacksGuide(transfer) && !issuing.unsure && !issuing.isPending && !issuing.isSuccess;
  const guard = useLeaveGuard(changed && !issuing.isSuccess && !nothingToIssue);
  // The first one that is wrong, once it is marked.
  useEffect(() => {
    if (attempts > 0) form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
  }, [attempts]);

  if (nothingToIssue) {
    const { guide } = transfer;
    return guide && transfer.status === "sent" ? (
      <EmptyState
        title={`Ya tiene la guía ${guide.series}-${guide.number}`}
        description="Un traslado lleva una sola."
      />
    ) : (
      <EmptyState
        title="Este traslado no necesita una guía"
        description="Se emite mientras los productos están en camino a otra sucursal."
      />
    );
  }

  return (
    <div ref={form} className="grid gap-4">
      <Section title="Qué viaja">
        <dl className="grid max-w-xl gap-1.5 text-sm">
          <Row label="Sale de">{from.branch.name}</Row>
          <Row label="Llega a">{to.branch.name}</Row>
        </dl>
        <ul aria-label="Productos de la guía" className="mt-3 divide-y border-t text-sm">
          {lines.map((line) => (
            <li key={line.id} className="flex justify-between gap-4 py-2">
              <span className="min-w-0 break-words">{line.product.name}</span>
              <span className="shrink-0 tabular-nums">
                {formatQuantity(line.quantity)} {line.product.unit}
              </span>
            </li>
          ))}
        </ul>
      </Section>
      <fieldset disabled={issuing.isPending} className="min-w-0">
        <CarriageFields
          draft={draft}
          errors={errors}
          transport={transport}
          onChange={(changes) => {
            setDraft((current) => ({ ...current, ...changes }));
            setChanged(true);
            issuing.clearError();
          }}
        />
      </fieldset>
      <IssueGuide
        issuing={issuing}
        errors={errors}
        readOnly={
          readOnly ?? (branch?.id === from.branch.id ? null : `Vuelve a la sucursal ${from.branch.name} para emitirla.`)
        }
        onReview={() => {
          setAttempts((count) => count + 1);
          const { request } = check();
          if (request) issuing.setReviewing(request);
        }}
      >
        {() => (
          <>
            <Row label="Motivo">Traslado N.º {transfer.number}</Row>
            <Row label="Sale de">{from.branch.name}</Row>
            <Row label="Llega a">{to.branch.name}</Row>
            <Row label="Productos">{lines.length === 1 ? "1 línea" : `${lines.length} líneas`}</Row>
          </>
        )}
      </IssueGuide>
      {guard.dialog}
    </div>
  );
}
