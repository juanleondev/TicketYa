"use client";

import { useQuery } from "@tanstack/react-query";
import type { IssueDespatchGuideResponse } from "@ticketya/erp-api/schemas/despatch-guides";
import Link from "next/link";
import { useState } from "react";
import { z } from "zod";
import { BackLink, EmptyState, ErrorState, PageHeader } from "@/components/common";
import { placesQuery } from "@/components/inventory/places";
import { useWorkspace } from "@/components/shell/workspace";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { apiErrorMessage, apiErrorStatus, parseResponse } from "@/lib/api";
import { canIssueGuides } from "@/lib/despatch-guides";
import { documentNumber } from "@/lib/document-status";
import { ALL_DOCUMENT_TYPES } from "@/lib/sales-document";
import { IssuedGuide } from "./issuing";
import { GuideForm } from "./new-guide";

/** Issues the guide of what a factura or a boleta sold, all of it or a part. */
export function DocumentGuide({ id }: { id: string }) {
  const { api, company, session, branch, readOnly } = useWorkspace();
  const allowed = canIssueGuides(session.roles);
  const isId = z.uuid().safeParse(id).success;
  const [issued, setIssued] = useState<IssueDespatchGuideResponse | null>(null);
  const places = useQuery(placesQuery(api));
  const query = useQuery({
    queryKey: ["to-send", id.toLowerCase()],
    queryFn: async () => {
      const param = { id };
      const [{ lines, otherGoods }, { document }] = await Promise.all([
        parseResponse(api["sales-documents"][":id"]["to-send"].$get({ param })),
        parseResponse(api["sales-documents"][":id"].$get({ param })),
      ]);
      const { customer } = document;
      const party = customer && (await parseResponse(api.parties[":id"].$get({ param: { id: customer.id } }))).party;
      return { lines, otherGoods, document, customer: party };
    },
    enabled: allowed && isId && !issued,
    // Always as it is now, and never again while they type.
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  });
  const document = query.data?.document;
  return (
    <>
      <BackLink href={`/sales/${id}`}>Volver al comprobante</BackLink>
      <PageHeader
        title="Emitir guía"
        description={
          document
            ? `De la ${ALL_DOCUMENT_TYPES[document.type].toLowerCase()} ${documentNumber(document)} · ${document.customer?.name ?? "Sin datos del cliente"}`
            : "La guía de remisión que acompaña a tus productos en el camino."
        }
      />
      {content()}
    </>
  );

  function content() {
    if (issued) {
      return (
        <IssuedGuide guide={issued.guide} shortages={issued.shortages}>
          <Link href={`/sales/${id}`} className={buttonVariants({ size: "lg", className: "h-11" })}>
            Volver al comprobante
          </Link>
        </IssuedGuide>
      );
    }
    if (!allowed) {
      return <EmptyState title="Tu rol no emite guías" description="Pídele al dueño el rol de ventas o de almacén." />;
    }
    const status = apiErrorStatus(query.error);
    if (!isId || status === 404) {
      return <EmptyState title="No encontramos este comprobante" description="Puede que el enlace esté incompleto." />;
    }
    if (!query.data || !places.data || !company) {
      // Its state does not allow it, and the API says why.
      if (status === 409) {
        return <EmptyState title="No puede tener una guía" description={apiErrorMessage(query.error)} />;
      }
      if (query.isError) return <ErrorState error={query.error} onRetry={query.refetch} />;
      if (places.isError) return <ErrorState error={places.error} onRetry={places.refetch} />;
      return <Skeleton className="h-96 w-full" role="status" aria-label="Cargando" />;
    }
    const { lines, otherGoods, customer } = query.data;
    if (lines.length === 0 && otherGoods.length === 0) {
      return (
        <EmptyState
          title="No queda nada por enviar"
          description="Lo que vendiste ya tiene guía, se devolvió o es un servicio."
        />
      );
    }
    const from = places.data.branches.find((row) => row.id === query.data.document.branchId);
    return (
      <GuideForm
        company={company}
        places={places.data}
        // From where it was sold, wherever they are now.
        branch={from ?? null}
        readOnly={
          from?.active === false
            ? `La sucursal ${from.name} está cerrada: no emite guías.`
            : (readOnly ??
              (branch?.id === from?.id ? null : `Vuelve a la sucursal ${from?.name ?? "de la venta"} para emitirla.`))
        }
        sale={{ document: query.data.document, lines, otherGoods, customer }}
        onIssued={setIssued}
      />
    );
  }
}
