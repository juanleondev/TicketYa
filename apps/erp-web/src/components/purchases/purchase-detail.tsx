"use client";

import { useQuery } from "@tanstack/react-query";
import type { Purchase } from "@ticketya/erp-api/schemas/purchases";
import { formatLimaDateTime } from "@ticketya/shared";
import Link from "next/link";
import { BackLink, EmptyState, ErrorState, Item, ItemSection, Notice, PageHeader } from "@/components/common";
import { placesQuery } from "@/components/inventory/places";
import { useWorkspace } from "@/components/shell/workspace";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatAmount, formatMoney } from "@/lib/amounts";
import { apiErrorStatus, parseResponse } from "@/lib/api";
import { formatDate } from "@/lib/dates";
import { formatRate, formatWithIgv, withIgv } from "@/lib/igv";
import { CURRENCIES } from "@/lib/parties";
import { METHODS } from "@/lib/payment";
import { discountWithIgv } from "@/lib/purchase-form";
import { formatPurchase, formatTerm, IGV_LABELS } from "@/lib/purchases";
import { formatQuantity } from "@/lib/stock";
import { returnable } from "@/lib/supplier-credit-note";
import { SUPPLIER_PAYMENTS_PATH } from "@/lib/supplier-payments";
import { cn } from "@/lib/utils";
import { ChangeButton, Shortages } from "./purchase-changes";
import { canBuyIn, canSeePurchases, NoPurchases } from "./purchase-list";
import { PurchaseStatus } from "./purchase-status";
import { RegisterSupplierPayment } from "./register-supplier-payment";
import { RegisterSupplierRefund, SupplierRefunds } from "./supplier-refunds";

export function PurchaseDetail({ id }: { id: string }) {
  const { api, session } = useWorkspace();
  const allowed = canSeePurchases(session.roles);
  const query = useQuery({
    queryKey: ["purchase", id.toLowerCase()],
    queryFn: async () => (await parseResponse(api.purchases[":id"].$get({ param: { id } }))).purchase,
    enabled: allowed,
  });
  if (!allowed) return <NoPurchases />;
  return (
    <>
      <BackLink href="/purchases">Compras</BackLink>
      {content()}
    </>
  );

  function content() {
    // 400: the address was typed or cut, and it is not an id. 404: also one of a branch the user may not see.
    if ([400, 404].includes(apiErrorStatus(query.error) ?? 0)) {
      return (
        <EmptyState
          title="No encontramos esta compra"
          description="Puede que el enlace esté incompleto o que sea de una sucursal a la que no tienes acceso."
        />
      );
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
    return (
      <>
        {query.isError ? (
          <div className="mb-4">
            <ErrorState error={query.error} onRetry={query.refetch} />
          </div>
        ) : null}
        <PurchaseData purchase={query.data} />
      </>
    );
  }
}

function PurchaseData({ purchase }: { purchase: Purchase }) {
  const { session } = useWorkspace();
  const { supplier, currency, payable } = purchase;
  const canChange = canBuyIn(session, purchase.branchId) && !purchase.deletedAt;
  const hasNotes = purchase.creditNotes.some(({ voidedAt }) => !voidedAt);
  const hasPayments = purchase.payments.some(({ voidedAt }) => !voidedAt);
  const balance = Number(payable?.balance ?? 0);
  return (
    <>
      <PageHeader
        title={formatPurchase(purchase)}
        description={supplier?.name ?? "Sin proveedor"}
        actions={
          !canChange ? null : (
            // Also when it is void: a payment form that was open must say that it was not saved.
            <div className="flex flex-wrap gap-2">
              {/* The API does not void it while it has credit notes or payments: they say so below. */}
              {purchase.status === "void" || hasNotes || hasPayments ? null : (
                <ChangeButton purchase={purchase} label={purchase.status === "draft" ? "Eliminar" : "Anular"} />
              )}
              {purchase.status === "draft" ? (
                <Link
                  href={`/purchases/${purchase.id}/edit`}
                  className={buttonVariants({ size: "lg", className: "h-11 lg:h-9" })}
                >
                  Continuar
                </Link>
              ) : purchase.status === "registered" && returnable(purchase).length > 0 ? (
                <Link
                  href={`/purchases/${purchase.id}/credit-note`}
                  className={buttonVariants({ variant: "outline", size: "lg", className: "h-11 lg:h-9" })}
                >
                  Registrar nota de crédito
                </Link>
              ) : null}
              {supplier ? (
                <RegisterSupplierPayment
                  supplierId={supplier.id}
                  purchaseId={purchase.id}
                  filters={{ branchId: purchase.branchId, currency }}
                  shown={purchase.status === "registered" && balance > 0}
                />
              ) : null}
              <RegisterSupplierRefund
                purchase={purchase}
                owes={balance < 0 ? (payable?.balance.replace("-", "") ?? null) : null}
              />
            </div>
          )
        }
      />
      <div className="grid gap-4">
        <Shortages purchase={purchase} />
        {purchase.deletedAt ? (
          <Notice title="Este borrador está eliminado">
            Se eliminó el {formatLimaDateTime(purchase.deletedAt)}. Se conserva para el historial.
          </Notice>
        ) : purchase.status === "draft" ? (
          <Notice title="Es un borrador">Todavía no ingresó stock ni generó una deuda.</Notice>
        ) : null}
        {purchase.voidedAt ? (
          <Notice title="Esta compra está anulada">
            Se anuló el {formatLimaDateTime(purchase.voidedAt)}: {purchase.voidReason}
          </Notice>
        ) : null}
        <div className="grid items-start gap-4 md:grid-cols-2">
          <ItemSection title="Documento">
            <Item label="Estado">
              <PurchaseStatus status={purchase.status} />
            </Item>
            <Item label="Proveedor">
              {supplier ? (
                <>
                  <Link href={`/suppliers/${supplier.id}`} className="text-primary underline-offset-4 hover:underline">
                    {supplier.name}
                  </Link>
                  <span className="block text-muted-foreground tabular-nums">RUC {supplier.docNumber}</span>
                </>
              ) : null}
            </Item>
            <Item label="Fecha de emisión">{purchase.issueDate && formatDate(purchase.issueDate)}</Item>
            <Item label="Ingreso al almacén">
              <Place purchase={purchase} />
            </Item>
            {purchase.registeredAt ? <Item label="Registrada">{formatLimaDateTime(purchase.registeredAt)}</Item> : null}
          </ItemSection>
          <ItemSection title="Pago">
            <Item label="Condición">{formatTerm(purchase.paymentTermDays)}</Item>
            <Item label="Moneda">
              {CURRENCIES[currency]}
              {purchase.exchangeRate ? (
                <span className="tabular-nums">, a S/ {purchase.exchangeRate} por dólar</span>
              ) : null}
            </Item>
            {payable && purchase.status === "registered" ? (
              <>
                <Item label="Vence">{formatDate(payable.dueDate)}</Item>
                <Item label={balance < 0 ? "Tu proveedor te debe" : "Por pagar"}>
                  <span className="font-medium tabular-nums">
                    {formatMoney(payable.balance.replace("-", ""), currency)}
                  </span>
                </Item>
              </>
            ) : null}
          </ItemSection>
        </div>
        <Lines purchase={purchase} />
        <Payments purchase={purchase} canChange={canChange} />
        <CreditNotes purchase={purchase} canChange={canChange} />
        <SupplierRefunds purchase={purchase} />
      </div>
    </>
  );
}

function Place({ purchase }: { purchase: Purchase }) {
  const { api } = useWorkspace();
  const { data } = useQuery(placesQuery(api));
  const branch = data?.branches.find(({ id }) => id === purchase.branchId);
  const warehouse = data?.warehouses.find(({ id }) => id === purchase.warehouseId);
  const place = [branch?.name, warehouse?.name].filter(Boolean).join(", ");
  return [purchase.receivedDate && formatDate(purchase.receivedDate), place].filter(Boolean).join(" · ") || "—";
}

function Lines({ purchase }: { purchase: Purchase }) {
  const { lines, currency } = purchase;
  // The unit cost has up to 6 decimals: all of them, as in the document.
  const cost = (value: string) => `${currency === "PEN" ? "S/" : "US$"} ${formatAmount(value, "price")}`;
  // What the discount or the exchange rate left different from what the document says.
  const showsReal = lines.some(
    ({ unitCost, netCostPen }) => netCostPen !== null && Number(netCostPen) !== Number(unitCost),
  );
  const totals: [string, string | null][] = [
    ["Descuento", Number(purchase.discount) > 0 ? `- ${formatMoney(discountWithIgv(purchase), currency)}` : null],
    ["Total", purchase.total && formatMoney(purchase.total, currency)],
    // For the accountant, below what was paid. A draft has none yet.
    [
      `IGV incluido${purchase.igvRate ? ` (${formatRate(purchase.igvRate)})` : ""}`,
      purchase.total && purchase.igv && formatMoney(purchase.igv, currency),
    ],
    ["Valor sin IGV", purchase.base && formatMoney(purchase.base, currency)],
  ];
  return (
    <section className="rounded-xl border bg-card shadow-sm" aria-labelledby="lines">
      <h2 id="lines" className="p-4 pb-2 font-medium">
        Productos
      </h2>
      {lines.length === 0 ? (
        <p className="px-4 pb-4 text-muted-foreground text-sm">No tiene productos todavía.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4">Producto</TableHead>
              <TableHead className="text-right">Cantidad</TableHead>
              <TableHead className="text-right">Costo con IGV</TableHead>
              {showsReal ? (
                // On a tablet it takes two lines: the table must fit.
                <TableHead className="min-w-28 whitespace-normal text-right">Costo real en soles, con IGV</TableHead>
              ) : null}
              <TableHead className="pr-4">IGV</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {lines.map((line) => (
              <TableRow key={line.id}>
                <TableCell className="w-full max-w-0 min-w-48 pl-4">
                  {/* Its movements, those of this purchase among them. */}
                  <Link
                    href={`/inventory/stock/${line.productId}`}
                    className="line-clamp-3 whitespace-normal font-medium underline-offset-4 hover:underline"
                  >
                    {line.productName}
                  </Link>
                  <span className="block text-muted-foreground tabular-nums">{line.productCode}</span>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatQuantity(line.quantity)} <span className="text-muted-foreground">{line.unitName}</span>
                  {Number(line.returned) > 0 ? (
                    <span className="block text-muted-foreground">Devuelto: {formatQuantity(line.returned)}</span>
                  ) : null}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {line.unitCost ? cost(withIgv(line.unitCost, line.igvRate)) : "—"}
                </TableCell>
                {showsReal ? (
                  <TableCell className="text-right tabular-nums">
                    {line.netCostPen ? formatWithIgv(line.netCostPen, line.igvRate, "PEN") : "—"}
                  </TableCell>
                ) : null}
                <TableCell className="pr-4">{line.igvType ? IGV_LABELS[line.igvType] : "—"}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <dl className="ml-auto grid w-full max-w-xs gap-1 p-4 text-sm empty:hidden">
        {totals.map(([label, value]) =>
          value ? (
            <div
              key={label}
              className={cn(
                "flex justify-between gap-4",
                label === "Total" && "border-t pt-1 font-medium",
                label.includes("IGV") && "text-muted-foreground",
              )}
            >
              <dt>{label}</dt>
              <dd className="tabular-nums">{value}</dd>
            </div>
          ) : null,
        )}
      </dl>
    </section>
  );
}

/** What was paid to the supplier, the void ones too. */
function Payments({ purchase: { payments, currency }, canChange }: { purchase: Purchase; canChange: boolean }) {
  if (payments.length === 0) return null;
  return (
    <section className="rounded-xl border bg-card p-4 shadow-sm" aria-labelledby="payments">
      <h2 id="payments" className="font-medium">
        Pagos
      </h2>
      {canChange && payments.some(({ voidedAt }) => !voidedAt) ? (
        <p className="mt-1 text-muted-foreground text-sm">
          Para anular la compra, primero el dueño debe anular sus pagos.
        </p>
      ) : null}
      <ul className="mt-3 grid gap-3 text-sm">
        {payments.map(({ id, method, reference, paidDate, amount, voidedAt, voidReason }) => (
          <li key={id} className="flex flex-wrap items-start justify-between gap-x-4 border-t pt-3">
            <div className="min-w-0">
              <Link
                href={`${SUPPLIER_PAYMENTS_PATH}/${id}`}
                className="font-medium text-primary tabular-nums underline-offset-4 hover:underline"
              >
                {formatDate(paidDate)}
              </Link>
              <p className="wrap-anywhere text-muted-foreground">
                {[METHODS[method], reference].filter(Boolean).join(" · ")}
              </p>
              {voidedAt ? (
                <p className="wrap-anywhere text-muted-foreground">
                  Anulado el {formatLimaDateTime(voidedAt)}: {voidReason}
                </p>
              ) : null}
            </div>
            <p className={cn("font-medium tabular-nums", voidedAt && "text-muted-foreground line-through")}>
              {formatMoney(amount, currency)}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What went back to the supplier, the void ones too. */
function CreditNotes({ purchase, canChange }: { purchase: Purchase; canChange: boolean }) {
  const { creditNotes, currency, lines } = purchase;
  if (creditNotes.length === 0) return null;
  return (
    <section className="rounded-xl border bg-card p-4 shadow-sm" aria-labelledby="credit-notes">
      <h2 id="credit-notes" className="font-medium">
        Notas de crédito del proveedor
      </h2>
      {canChange && creditNotes.some(({ voidedAt }) => !voidedAt) ? (
        <p className="mt-1 text-muted-foreground text-sm">Para anular la compra, primero anula sus notas.</p>
      ) : null}
      <ul className="mt-3 grid gap-4 text-sm">
        {creditNotes.map((note) => {
          const code = [note.series, note.number].filter(Boolean).join("-");
          return (
            <li key={note.id} aria-label={`Nota ${code}`} className="border-t pt-3">
              <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                <div>
                  <p className="font-medium tabular-nums">{code}</p>
                  <p className="text-muted-foreground">
                    Emitida el {formatDate(note.issueDate)} · Salió el {formatDate(note.returnedDate)}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <p className={cn("font-medium tabular-nums", note.voidedAt && "text-muted-foreground line-through")}>
                    {formatMoney(note.total, currency)}
                  </p>
                  {canChange && !note.voidedAt ? (
                    <ChangeButton purchase={purchase} note={note} label="Anular nota" />
                  ) : null}
                </div>
              </div>
              <ul className="mt-1">
                {note.lines.map(({ purchaseLineId, quantity }) => {
                  const line = lines.find(({ id }) => id === purchaseLineId);
                  return (
                    <li key={purchaseLineId} className="wrap-anywhere">
                      {formatQuantity(quantity)} {line?.unitName} · {line?.productName}
                    </li>
                  );
                })}
              </ul>
              {note.voidedAt ? (
                <p className="mt-1 text-muted-foreground">
                  Anulada el {formatLimaDateTime(note.voidedAt)}: {note.voidReason}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
