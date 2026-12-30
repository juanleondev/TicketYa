"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { PurchaseListQuery, PurchaseSummary } from "@ticketya/erp-api/schemas/purchases";
import { branchScope, type Session } from "@ticketya/erp-api/session";
import { toLimaExcelSerial } from "@ticketya/shared";
import type { XlsxCell } from "@ticketya/shared/xlsx";
import { PlusIcon } from "lucide-react";
import Link from "next/link";
import { useCallback, useId, useMemo, useState } from "react";
import { EmptyState } from "@/components/common";
import { placesQuery } from "@/components/inventory/places";
import { DataList } from "@/components/list/data-list";
import { useWorkspace } from "@/components/shell/workspace";
import { buttonVariants } from "@/components/ui/button";
import { formatMoney } from "@/lib/amounts";
import { parseResponse } from "@/lib/api";
import { branchColumn, NO_BRANCH } from "@/lib/branches";
import { formatDate } from "@/lib/dates";
import type { Column, ListQuery } from "@/lib/list";
import { CURRENCIES } from "@/lib/parties";
import { DOCUMENT_TYPES, formatPurchase, formatTerm, isDocumentText, STATUSES } from "@/lib/purchases";
import { PurchaseStatus } from "./purchase-status";
import { type Supplier, SupplierInput } from "./supplier-input";

type Row = PurchaseSummary & { branchName: string };

const day = (date: string | null): XlsxCell =>
  date && { type: "date", value: toLimaExcelSerial(`${date}T00:00:00-05:00`) };
const amount = (value: string | null): XlsxCell => value && { type: "decimal", value };

const COLUMNS: Column<Row>[] = [
  {
    header: "Emisión",
    cell: ({ issueDate }) => <span className="tabular-nums">{issueDate ? formatDate(issueDate) : "—"}</span>,
    excel: ({ issueDate }) => day(issueDate),
    width: 18,
  },
  {
    header: "Documento",
    cell: (row) => (
      <Link
        href={`/purchases/${row.id}`}
        className="font-medium text-primary tabular-nums underline-offset-4 hover:underline"
      >
        {formatPurchase(row)}
      </Link>
    ),
  },
  { header: "Tipo", excel: ({ documentType }) => DOCUMENT_TYPES[documentType], width: 16 },
  { header: "Serie", excel: ({ series }) => series, width: 10 },
  { header: "Número", excel: ({ number }) => number, width: 14 },
  {
    header: "Proveedor",
    cell: ({ supplier }) =>
      supplier ? (
        <>
          <span className="block truncate">{supplier.name}</span>
          <span className="block text-muted-foreground tabular-nums">{supplier.docNumber}</span>
        </>
      ) : (
        <span className="text-muted-foreground">Sin proveedor</span>
      ),
    excel: ({ supplier }) => supplier?.name,
    width: 40,
    className: "w-full max-w-0 min-w-32 lg:min-w-48",
  },
  { header: "RUC", excel: ({ supplier }) => supplier?.docNumber, width: 14 },
  { header: "Ingreso", excel: ({ receivedDate }) => day(receivedDate), width: 18 },
  {
    header: "Pago",
    cell: ({ paymentTermDays }) => formatTerm(paymentTermDays),
    excel: ({ paymentTermDays }) => formatTerm(paymentTermDays),
    width: 12,
    // On a tablet the total must fit. The page of the purchase has it.
    className: "hidden lg:table-cell",
  },
  {
    header: "Estado",
    cell: (row) => <PurchaseStatus status={row.status} />,
    excel: ({ status }) => STATUSES[status],
    width: 12,
  },
  { header: "Moneda", excel: ({ currency }) => CURRENCIES[currency], width: 10 },
  { header: "Tipo de cambio", excel: ({ exchangeRate }) => amount(exchangeRate), width: 14 },
  { header: "Valor de compra", excel: ({ base }) => amount(base), width: 16 },
  { header: "IGV", excel: ({ igv }) => amount(igv), width: 14 },
  {
    header: "Total",
    cell: ({ total, currency }) => (
      <span className="font-medium tabular-nums">{total ? formatMoney(total, currency) : "—"}</span>
    ),
    excel: ({ total }) => amount(total),
    width: 16,
    className: "text-right",
  },
];

/** Who may see what things cost. The API refuses everyone else. */
export const canSeePurchases = (roles: readonly string[]) =>
  roles.some((role) => role === "owner" || role === "accountant" || role === "warehouse");

/** Who may register them, as in the API. */
export const canBuy = (roles: readonly string[]) => roles.some((role) => role === "owner" || role === "warehouse");

/** Whether they may save it: also in its branch, where some only look. */
export function canBuyIn(session: Session, branchId: string): boolean {
  const { write } = branchScope(session);
  return canBuy(session.roles) && (write === "all" || write.includes(branchId));
}

export function NewPurchaseLink() {
  const { session } = useWorkspace();
  if (!canBuy(session.roles)) return null;
  return (
    <Link href="/purchases/new" className={buttonVariants({ size: "lg" })}>
      <PlusIcon /> Registrar compra
    </Link>
  );
}

export const NoPurchases = () => (
  <EmptyState title="No tienes acceso a las compras" description="Muestran lo que cuesta cada producto." />
);

export function PurchaseList() {
  const { api, session, company, branches, branch, branchFilter, allBranches } = useWorkspace();
  const client = useQueryClient();
  const fetchPage = useCallback(
    async ({ q, ...query }: ListQuery) => {
      if (q && !isDocumentText(q)) return { rows: [], total: 0 };
      // The filters of the screen are the ones of the API.
      const filters = query as Pick<PurchaseListQuery, "status" | "currency"> & ListQuery;
      const { purchases, total } = await parseResponse(
        api.purchases.$get({ query: { ...filters, ...branchFilter, ...(q && { number: q }) } }),
      );
      // Also the closed ones, which keep their purchases.
      let places = allBranches ? (await client.fetchQuery(placesQuery(api))).branches : [];
      const isKnown = ({ branchId }: { branchId: string }) => places.some(({ id }) => id === branchId);
      if (allBranches && !purchases.every(isKnown)) {
        // A branch opened with the screen on.
        places = (await client.fetchQuery({ ...placesQuery(api), staleTime: 0 })).branches;
      }
      const nameOf = (id: string) => places.find((place) => place.id === id)?.name ?? "—";
      return { rows: purchases.map((row): Row => ({ ...row, branchName: nameOf(row.branchId) })), total };
    },
    [api, client, branchFilter, allBranches],
  );
  const columns = useMemo(() => (allBranches ? [branchColumn<Row>(), ...COLUMNS] : COLUMNS), [allBranches]);

  if (!canSeePurchases(session.roles)) {
    return <NoPurchases />;
  }
  if (!company) {
    return (
      <EmptyState
        title="Todavía no hay compras"
        description="Primero registra los datos de tu empresa en Configuración."
      />
    );
  }
  if (!branchFilter) {
    return branches.length === 0 ? (
      <EmptyState title="No hay sucursales para ver" description={NO_BRANCH} />
    ) : (
      <EmptyState title="Elige una sucursal" description="Aquí verás lo que compró." />
    );
  }
  return (
    <DataList
      queryKey={["purchases", branchFilter.branchId ?? "all"]}
      fetchPage={fetchPage}
      columns={columns}
      rowKey={({ id }) => id}
      search="Buscar por número, como F001-123"
      fields={{ supplierId: (id, onChange) => <SupplierFilter id={id} onChange={onChange} /> }}
      selects={{
        status: { label: "Estado", options: STATUSES },
        currency: { label: "Moneda", options: CURRENCIES },
      }}
      dates
      exportName={`compras ${branch?.name ?? "todas las sucursales"}`}
      empty={{ title: "Todavía no hay compras", description: "Aquí verás lo que compras a tus proveedores." }}
    />
  );
}

/** The address only has the id: after a reload, or with a link, the name comes from the API. */
export function SupplierFilter({ id, onChange }: { id: string; onChange: (id: string) => void }) {
  const { api } = useWorkspace();
  const field = useId();
  const [chosen, setChosen] = useState<Supplier | null>(null);
  const known = chosen?.id === id;
  const { data, isError } = useQuery({
    queryKey: ["party", id],
    queryFn: async () => (await parseResponse(api.parties[":id"].$get({ param: { id } }))).party,
    enabled: id !== "" && !known,
  });
  const supplier = useMemo(
    () => (known ? chosen : (data ?? { id, name: isError ? "Proveedor desconocido" : "", docNumber: "" })),
    [known, chosen, data, id, isError],
  );
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={field} className="text-muted-foreground text-sm">
        Proveedor
      </label>
      <SupplierInput
        id={field}
        className="w-48"
        value={id ? supplier : null}
        dropOnLeave
        onChange={(next) => {
          setChosen(next);
          onChange(next?.id ?? "");
        }}
      />
    </div>
  );
}
