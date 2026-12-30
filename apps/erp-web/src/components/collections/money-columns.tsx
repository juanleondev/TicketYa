import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { type Currency, formatMoney } from "@/lib/amounts";
import { COLLECTION_METHODS, type CollectionMethod, CURRENCY_NAMES } from "@/lib/collections";
import { excelDate, formatDate } from "@/lib/dates";
import type { Column } from "@/lib/list";
import { cn } from "@/lib/utils";

interface Voidable {
  voidedAt: string | null;
}
type Customer = { customer: { name: string; docNumber: string } | null };
type Method = { method: CollectionMethod; reference: string | null };

/** Columns that the lists of Cobranzas share, for the screen and for Excel. */
export const dateColumn = <Row,>(day: (row: Row) => string, href: (row: Row) => string): Column<Row> => ({
  header: "Fecha",
  cell: (row) => (
    <Link href={href(row)} className="font-medium text-primary tabular-nums underline-offset-4 hover:underline">
      {formatDate(day(row))}
    </Link>
  ),
  excel: (row) => excelDate(day(row)),
  width: 12,
});

export const customerColumns = <Row extends Customer>(): Column<Row>[] => [
  {
    header: "Cliente",
    cell: ({ customer }) =>
      customer ? (
        <>
          <span className="line-clamp-2 whitespace-normal">{customer.name}</span>
          <span className="block text-muted-foreground tabular-nums">{customer.docNumber}</span>
        </>
      ) : (
        <span className="text-muted-foreground">Sin cliente</span>
      ),
    excel: ({ customer }) => customer?.name ?? "Sin cliente",
    width: 40,
    className: "w-full max-w-0 min-w-48",
  },
  { header: "Documento", excel: ({ customer }) => customer?.docNumber ?? null, width: 14 },
];

export const methodColumns = <Row extends Method>(): Column<Row>[] => [
  {
    header: "Medio de pago",
    cell: ({ method, reference }) => (
      <>
        {COLLECTION_METHODS[method]}
        {reference ? (
          <span className="wrap-anywhere block max-w-56 whitespace-normal text-muted-foreground">{reference}</span>
        ) : null}
      </>
    ),
    excel: ({ method }) => COLLECTION_METHODS[method],
    width: 18,
    className: "min-w-40",
  },
  { header: "N.º de operación", excel: ({ reference }) => reference, width: 24 },
];

/** `feminine`: "devolución" needs "Anulada", and "cobro" needs "Anulado". */
export const statusColumns = <Row extends Voidable & { voidReason: string | null }>(
  feminine = false,
): Column<Row>[] => {
  const voided = feminine ? "Anulada" : "Anulado";
  return [
    {
      header: "Estado",
      cell: ({ voidedAt }) => (voidedAt ? <Badge variant="destructive">{voided}</Badge> : null),
      excel: ({ voidedAt }) => (voidedAt ? voided : "Vigente"),
      width: 10,
    },
    { header: "Motivo de anulación", excel: ({ voidReason }) => voidReason, width: 30 },
  ];
};

export const currencyColumn = <Row extends { currency: Currency }>(): Column<Row> => ({
  header: "Moneda",
  excel: ({ currency }) => CURRENCY_NAMES[currency],
  width: 10,
});

export const amountColumn = <Row extends { currency: Currency; voidedAt?: string | null }>(
  header: string,
  amount: (row: Row) => string,
): Column<Row> => ({
  header,
  cell: (row) => (
    <span className={cn("tabular-nums", row.voidedAt && "text-muted-foreground line-through")}>
      {formatMoney(amount(row), row.currency)}
    </span>
  ),
  excel: (row) => ({ type: "decimal", value: amount(row) }),
  width: 14,
  className: "text-right",
});
