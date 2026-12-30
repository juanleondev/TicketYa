import {
  computeSaleNoteTotals,
  formatLimaDateTime,
  formatPEN,
  formatSaleNoteNumber,
  lineTotal,
  type SaleNoteInput,
  type TicketSettings,
  type TicketWidth,
} from "@ticketya/shared";
import type { SaleNotePrintInfo } from "../local-db";
import { customerDocLabel } from "./customer";
import { documentLabel } from "./document";
import { formatQuantity } from "./money";

/** Everything the printed ticket shows, already formatted (Spanish, soles, Lima time). */
export interface TicketData {
  width: TicketWidth;
  logoDataUrl: string | null;
  businessName: string;
  ruc: string | null;
  address: string | null;
  phone: string | null;
  number: string;
  issuedAt: string;
  sellerName: string | null;
  customer: { document: string | null; name: string | null } | null;
  items: Array<{
    id: string;
    description: string;
    detail: string;
    discount: string | null;
    total: string;
  }>;
  subtotal: string;
  discount: string | null;
  total: string;
  payments: Array<{ id: string; name: string; amount: string; reference: string | null }>;
  tendered: string | null;
  change: string | null;
  footer: string | null;
  /** Document the customer asked for, e.g. `Boleta`. The ticket is not that document. */
  requestedDocument: string | null;
}

export interface TicketContext {
  settings: TicketSettings;
  /** The register's store: its address and phone replace the business ones when set. */
  store?: { address: string | null; phone?: string | null } | null;
  logoDataUrl?: string | null;
}

export function buildTicketData(
  note: SaleNoteInput & { printInfo?: SaleNotePrintInfo },
  context: TicketContext,
): TicketData {
  const { settings } = context;
  const totals = computeSaleNoteTotals(note.items, note.discount);
  const discount = totals.itemsDiscount + totals.noteDiscount;
  const customer = note.customer;
  const document = customer?.docNumber ? `${customerDocLabel(customer.docType)} ${customer.docNumber}` : null;
  const paymentNames = note.printInfo?.paymentMethodNames ?? {};
  const change = note.printInfo?.change ?? null;

  return {
    width: settings.ticketWidth,
    logoDataUrl: settings.hasLogo ? (context.logoDataUrl ?? null) : null,
    businessName: settings.businessName,
    ruc: settings.ruc,
    address: context.store?.address ?? settings.address,
    phone: context.store?.phone ?? settings.phone,
    number: formatSaleNoteNumber(note.series, note.number),
    issuedAt: formatLimaDateTime(note.issuedAt),
    sellerName: note.printInfo?.sellerName ?? null,
    customer: document || customer?.name ? { document, name: customer?.name ?? null } : null,
    items: note.items.map((item) => ({
      id: item.id,
      description: item.description,
      detail: `${formatQuantity(item.quantity)} x ${formatPEN(item.unitPrice)}`,
      discount: item.discount > 0 ? `-${formatPEN(item.discount)}` : null,
      total: formatPEN(lineTotal(item)),
    })),
    subtotal: formatPEN(totals.subtotal),
    discount: discount > 0 ? `-${formatPEN(discount)}` : null,
    total: formatPEN(totals.total),
    payments: note.payments.map((payment) => ({
      id: payment.id,
      name: paymentNames[payment.paymentMethodId] ?? "Pago",
      amount: formatPEN(payment.amount),
      reference: payment.reference ?? null,
    })),
    tendered: note.tendered != null ? formatPEN(note.tendered) : null,
    change: change !== null && note.tendered != null ? formatPEN(change) : null,
    footer: settings.ticketFooter,
    requestedDocument: note.requestedDocument ? documentLabel(note.requestedDocument) : null,
  };
}
