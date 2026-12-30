"use client";

import { useQuery } from "@tanstack/react-query";
import type { Party, PartyResponse } from "@ticketya/erp-api/schemas/parties";
import { formatLimaDateTime } from "@ticketya/shared";
import Link from "next/link";
import { useState } from "react";
import { BackLink, EmptyState, ErrorState, Item, ItemSection, Notice, PageHeader } from "@/components/common";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { apiErrorStatus, parseResponse } from "@/lib/api";
import { canSeeDebts, statementPath } from "@/lib/collections";
import {
  CURRENCIES,
  formatAddress,
  formatCredit,
  formatDocument,
  formatTaxStatus,
  hasTaxProblem,
  PARTY_KINDS,
  type PartyKind,
} from "@/lib/parties";
import { DeleteParty } from "./delete-party";
import { PartyAddresses } from "./party-addresses";
import { PartyDialog } from "./party-dialog";
import { TaxStatus } from "./tax-status";

type PartyWithAddresses = PartyResponse["party"];

export function PartyDetail({ kind, id }: { kind: PartyKind; id: string }) {
  const { api } = useWorkspace();
  const { path, plural, one } = PARTY_KINDS[kind];
  const query = useQuery({
    // Lower case, as the API gives it: others refresh it by that id.
    queryKey: ["party", id.toLowerCase()],
    queryFn: async () => (await parseResponse(api.parties[":id"].$get({ param: { id } }))).party,
  });
  return (
    <>
      <BackLink href={path}>{plural}</BackLink>
      {content()}
    </>
  );

  function content() {
    // 400: the address was typed or cut, and it is not an id.
    if ([400, 404].includes(apiErrorStatus(query.error) ?? 0)) {
      return <EmptyState title={`No encontramos este ${one}`} description="Puede que el enlace esté incompleto." />;
    }
    if (!query.data) {
      if (query.isError) return <ErrorState error={query.error} onRetry={query.refetch} />;
      return (
        <div className="grid gap-3" role="status" aria-label="Cargando">
          <Skeleton className="h-8 w-72 max-w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      );
    }
    // With data, above it: a refresh that fails must not close the form that is open.
    return (
      <>
        {query.isError ? (
          <div className="mb-4">
            <ErrorState error={query.error} onRetry={query.refetch} />
          </div>
        ) : null}
        <PartyData party={query.data} kind={kind} />
      </>
    );
  }
}

function PartyData({ party, kind }: { party: PartyWithAddresses; kind: PartyKind }) {
  const { session } = useWorkspace();
  return (
    <>
      <PageHeader
        title={party.name}
        description={party.tradeName ?? undefined}
        actions={
          party.deletedAt ? null : (
            <>
              <DeleteParty party={party} kind={kind} />
              <EditParty party={party} kind={kind} />
            </>
          )
        }
      />
      <div className="grid gap-4">
        {party.deletedAt ? (
          <Notice title="Está eliminado">
            Se eliminó el {formatLimaDateTime(party.deletedAt)}. Sus datos se conservan para el historial.
          </Notice>
        ) : null}
        {hasTaxProblem(party) ? (
          <Notice title={`SUNAT lo reporta como ${formatTaxStatus(party)}`}>
            Confirma su situación antes de emitirle o recibirle una factura.
          </Notice>
        ) : null}
        <div className="grid items-start gap-4 md:grid-cols-2">
          <ItemSection title="Datos">
            <Item label="Documento">
              <span className="tabular-nums">{formatDocument(party)}</span>
            </Item>
            <Item label="Dirección fiscal">{formatAddress(party)}</Item>
            {party.docType === "ruc" ? (
              <Item label="Estado en SUNAT">
                <TaxStatus party={party} />
                {party.taxCheckedAt ? (
                  <span className="mt-1 block text-muted-foreground text-xs">
                    Consultado el {formatLimaDateTime(party.taxCheckedAt)}
                  </span>
                ) : null}
              </Item>
            ) : null}
          </ItemSection>
          <ItemSection title="Contacto">
            <Item label="Nombre">{party.contactName}</Item>
            <Item label="Teléfono">{party.contactPhone}</Item>
            <Item label="Correo">{party.contactEmail}</Item>
          </ItemSection>
          {party.isCustomer ? (
            <ItemSection title="Como cliente">
              <Item label="Crédito">
                <span className="tabular-nums">{formatCredit(party)}</span>
              </Item>
              <Item label="Vendedor">{party.sellerName}</Item>
              {canSeeDebts(session.roles) ? (
                <Item label="Cobranzas">
                  <Link href={statementPath(party.id)} className="text-primary underline-offset-4 hover:underline">
                    Ver su estado de cuenta
                  </Link>
                </Item>
              ) : null}
            </ItemSection>
          ) : null}
          {party.isSupplier ? (
            <ItemSection title="Como proveedor">
              <Item label="Moneda en la que factura">{CURRENCIES[party.supplierCurrency]}</Item>
            </ItemSection>
          ) : null}
        </div>
        {party.isCustomer || party.addresses.length > 0 ? <PartyAddresses party={party} /> : null}
      </div>
    </>
  );
}

/** Its own component: it keeps the form open while the page loads the data again. */
function EditParty({ party, kind }: { party: Party; kind: PartyKind }) {
  const [editing, setEditing] = useState(false);
  const close = () => setEditing(false);
  return (
    <>
      <Button size="lg" className="h-11 lg:h-9" onClick={() => setEditing(true)}>
        Editar
      </Button>
      {editing ? <PartyDialog kind={kind} party={party} onDone={close} onClose={close} /> : null}
    </>
  );
}
