"use client";

import type { Party } from "@ticketya/erp-api/schemas/parties";
import { PlusIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import { PageHeader } from "@/components/common";
import { DataList } from "@/components/list/data-list";
import { useWorkspace } from "@/components/shell/workspace";
import { Button } from "@/components/ui/button";
import { parseResponse } from "@/lib/api";
import type { Column, ListQuery } from "@/lib/list";
import {
  CURRENCIES,
  DOC_TYPES,
  formatAddress,
  formatCredit,
  formatDocument,
  formatTaxStatus,
  PARTY_KINDS,
  type PartyKind,
} from "@/lib/parties";
import { PartyDialog } from "./party-dialog";
import { TaxStatus } from "./tax-status";

const dash = <span className="text-muted-foreground">—</span>;

function columnsOf(kind: PartyKind): Column<Party>[] {
  const { path } = PARTY_KINDS[kind];
  const terms: Column<Party>[] =
    kind === "customer"
      ? [
          { header: "Crédito", cell: (party) => <span className="tabular-nums">{formatCredit(party)}</span> },
          { header: "Días de crédito", excel: (party) => party.paymentTermDays, width: 16 },
          {
            header: "Límite de crédito (S/)",
            excel: (party) => ({ type: "decimal", value: party.creditLimit }),
            width: 20,
          },
          { header: "Vendedor", excel: (party) => party.sellerName, width: 24 },
        ]
      : [
          {
            header: "Moneda",
            cell: (party) => CURRENCIES[party.supplierCurrency],
            excel: (party) => CURRENCIES[party.supplierCurrency],
            width: 12,
          },
        ];
  return [
    {
      header: "Nombre",
      cell: (party) => (
        <>
          <Link
            href={`${path}/${party.id}`}
            className="block truncate font-medium text-primary underline-offset-4 hover:underline"
          >
            {party.name}
          </Link>
          {party.tradeName ? <span className="block truncate text-muted-foreground">{party.tradeName}</span> : null}
        </>
      ),
      excel: (party) => party.name,
      width: 40,
      className: "w-full max-w-0 min-w-56",
    },
    { header: "Nombre comercial", excel: (party) => party.tradeName, width: 30 },
    { header: "Documento", cell: (party) => <span className="tabular-nums">{formatDocument(party)}</span> },
    { header: "Tipo de documento", excel: (party) => DOC_TYPES[party.docType], width: 20 },
    { header: "Número de documento", excel: (party) => party.docNumber, width: 20 },
    {
      header: "Contacto",
      cell: ({ contactName, contactPhone, contactEmail }) => {
        const [first, second] = [contactName, contactPhone, contactEmail].filter(Boolean);
        return first ? (
          <>
            <span className="block max-w-48 truncate">{first}</span>
            {second ? <span className="block max-w-48 truncate text-muted-foreground">{second}</span> : null}
          </>
        ) : (
          dash
        );
      },
      excel: (party) => party.contactName,
      width: 24,
    },
    { header: "Teléfono", excel: (party) => party.contactPhone, width: 16 },
    { header: "Correo", excel: (party) => party.contactEmail, width: 28 },
    { header: "Dirección", excel: formatAddress, width: 50 },
    ...terms,
    {
      header: "SUNAT",
      cell: (party) => (party.docType === "ruc" ? <TaxStatus party={party} /> : dash),
      excel: formatTaxStatus,
      width: 22,
    },
  ];
}

export function PartyList({ kind }: { kind: PartyKind }) {
  const { api, company } = useWorkspace();
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const { path, plural, one, description } = PARTY_KINDS[kind];
  const columns = useMemo(() => columnsOf(kind), [kind]);
  const fetchPage = useCallback(
    async ({ page, pageSize, q }: ListQuery) => {
      const json = { role: kind, q, page: Number(page), pageSize: Number(pageSize) };
      const { parties, total } = await parseResponse(api.parties.search.$post({ json }));
      return { rows: parties, total };
    },
    [api, kind],
  );
  const add = (
    <Button size="lg" className="h-11 lg:h-9" onClick={() => setAdding(true)}>
      <PlusIcon /> Nuevo {one}
    </Button>
  );
  return (
    <>
      <PageHeader title={plural} description={description} actions={company ? add : null} />
      <DataList
        queryKey={["parties", kind]}
        fetchPage={fetchPage}
        columns={columns}
        rowKey={(party) => party.id}
        search="Buscar por nombre o documento"
        exportName={plural.toLowerCase()}
        empty={{
          title: `Todavía no hay ${plural.toLowerCase()}`,
          // The API needs the company first.
          description: company
            ? `Registra el primero con «Nuevo ${one}».`
            : "Primero registra los datos de tu empresa en Configuración.",
        }}
      />
      {adding ? (
        <PartyDialog
          kind={kind}
          onDone={(party) => {
            setAdding(false);
            router.push(`${path}/${party.id}`);
          }}
          onClose={() => setAdding(false)}
        />
      ) : null}
    </>
  );
}
