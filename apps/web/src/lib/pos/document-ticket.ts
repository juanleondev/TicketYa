import { formatLimaDateTime, formatPEN, formatSaleNoteNumber, type TicketWidth } from "@ticketya/shared";
import type { LocalSaleNote } from "../local-db";
import { customerDocLabel } from "./customer";
import type { PrintableDocument } from "./document-print";
import type { TicketContext } from "./ticket";

/** The paper of a boleta or factura, already formatted. */
export interface DocumentTicketData {
  width: TicketWidth;
  logoDataUrl: string | null;
  businessName: string;
  ruc: string;
  address: string | null;
  phone: string | null;
  title: string;
  number: string;
  facts: Array<[label: string, value: string]>;
  items: Array<{ id: number; description: string; detail: string; total: string }>;
  amounts: Array<[label: string, value: string]>;
  total: string;
  words: string;
  hash: string;
  qrText: string;
  footer: string | null;
}

const TITLES = { boleta: "Boleta de venta electrónica", factura: "Factura electrónica" } as const;

/** An amount of the ERP, `"118.00"`. */
const money = (amount: string) => formatPEN(Math.round(Number(amount) * 100));

/** `S/ 5.90`, with more decimals only when the price has them. */
function unitPrice(price: string): string {
  const [whole = "0", decimals = ""] = price.split(".");
  return `${formatPEN(Number(whole) * 100).slice(0, -3)}.${decimals.replace(/0+$/, "").padEnd(2, "0")}`;
}

/** `F001-12`, as SUNAT writes it. */
export const documentNumber = ({ series, number }: Pick<PrintableDocument, "series" | "number">) =>
  `${series}-${number}`;

/** Who sells and to whom come from the document, as it was issued; the logo, phone and footer are the register's. */
export function buildDocumentTicket(
  document: PrintableDocument,
  note: Pick<LocalSaleNote, "series" | "number" | "printInfo">,
  { settings, store, logoDataUrl }: TicketContext,
): DocumentTicketData {
  const { customer, issuer } = document;
  const amounts: DocumentTicketData["amounts"] = [["Gravado", money(document.taxed)]];
  if (Number(document.exempt) > 0) amounts.push(["Exonerado", money(document.exempt)]);
  if (Number(document.unaffected) > 0) amounts.push(["Inafecto", money(document.unaffected)]);
  amounts.push([`IGV (${Number(document.igvPercentage)} %)`, money(document.igv)]);
  const facts: DocumentTicketData["facts"] = [
    ["Fecha", formatLimaDateTime(document.issuedAt)],
    ["Cliente", customer?.name ?? "Clientes varios"],
  ];
  if (customer) facts.push([customerDocLabel(customer.docType), customer.docNumber]);
  if (customer?.address) facts.push(["Dirección", customer.address]);
  facts.push(["Moneda", "Soles"], ["Forma de pago", "Contado"]);
  if (note.printInfo?.sellerName) facts.push(["Vendedor", note.printInfo.sellerName]);
  facts.push(["Nota", formatSaleNoteNumber(note.series, note.number)]);

  return {
    width: settings.ticketWidth,
    logoDataUrl: settings.hasLogo ? (logoDataUrl ?? null) : null,
    businessName: issuer.name,
    ruc: issuer.ruc,
    address: issuer.address,
    phone: store?.phone ?? settings.phone,
    title: TITLES[document.type],
    number: documentNumber(document),
    facts,
    items: document.lines.map((line, index) => ({
      id: index,
      description: line.description,
      detail: `${Number(line.quantity)} ${line.unitName} x ${unitPrice(line.unitPrice)}`,
      total: money(line.total),
    })),
    amounts,
    total: money(document.total),
    words: document.words,
    hash: document.hash,
    qrText: document.qrText,
    footer: settings.ticketFooter,
  };
}
