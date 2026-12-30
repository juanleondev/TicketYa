import { amountInWords } from "@ticketya/erp-api/amount-in-words";
import type { PrintableDocument } from "@ticketya/erp-api/schemas/document-links";
import { formatLimaDateTime } from "@ticketya/shared";
import { Fragment, type ReactNode } from "react";
import { QrCode } from "@/components/qr-code";
import { formatMoney, formatQuantity, formatUnitPrice } from "@/lib/amounts";
import { formatDate } from "@/lib/dates";
import { documentNumber } from "@/lib/document-status";
import { DOC_TYPES, formatAddress } from "@/lib/parties";
import { CONDITIONS } from "@/lib/payment";
import { PRINTED_TYPES, qrText } from "@/lib/printed-document";

export type Paper = "a4" | "80mm";
interface Props {
  document: PrintableDocument;
  /** Digest of the signature of the file that SUNAT has. */
  hash: string;
  logo?: string;
  phone?: string | null;
  seller: string | null;
}

/** What the customer takes. Black on white, and only with what the document had when it was issued. */
export const PrintedDocument = ({ paper, ...props }: Props & { paper: Paper }) =>
  paper === "a4" ? <Sheet {...props} /> : <Ticket {...props} />;

function Sheet(props: Props) {
  const { document } = props;
  const { currency } = document;
  return (
    <article className="w-[186mm] text-[9.5pt] leading-snug">
      <header className="flex items-start gap-6">
        <div className="flex min-w-0 flex-1 items-start gap-4">
          <Logo src={props.logo} className="max-h-[24mm] max-w-[45mm]" />
          <Issuer {...props} />
        </div>
        <div className="w-[62mm] shrink-0 border border-black px-3 py-4 text-center">
          <p className="tabular-nums">RUC {document.issuer.ruc}</p>
          <Title document={document} />
        </div>
      </header>
      <Facts rows={factsOf(props)} className="mt-5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5" />
      <table className="mt-5 w-full border-collapse">
        <thead>
          <tr className="border-black border-y text-left">
            {["Código", "Descripción", "Cantidad", "Unidad", "P. unitario", "Importe"].map((name, index) => (
              <th
                key={name}
                className={`whitespace-nowrap py-1.5 pr-3 font-semibold last:pr-0 ${index === 2 || index > 3 ? "text-right" : ""}`}
              >
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {document.lines.map((line) => (
            <tr key={line.position} className="break-inside-avoid border-neutral-300 border-b align-top tabular-nums">
              <td className="min-w-[20mm] wrap-anywhere py-1.5 pr-3">{line.code ?? "—"}</td>
              <td className="w-full wrap-anywhere py-1.5 pr-3">{line.description}</td>
              <td className="py-1.5 pr-3 text-right">{formatQuantity(line.quantity)}</td>
              <td className="whitespace-nowrap py-1.5 pr-3">{line.unitName}</td>
              <td className="whitespace-nowrap py-1.5 pr-3 text-right">{formatUnitPrice(line.unitPrice, currency)}</td>
              <td className="whitespace-nowrap py-1.5 text-right">{formatMoney(line.total, currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="break-inside-avoid">
        <div className="mt-4 flex items-start justify-between gap-8">
          <div className="min-w-0 flex-1">
            <Words document={document} />
            <Instalments document={document} />
          </div>
          <Totals document={document} className="w-[70mm]" />
        </div>
        <footer className="mt-6 flex items-center gap-4">
          <Qr {...props} className="size-[36mm]" />
          <Legal {...props} />
        </footer>
      </div>
    </article>
  );
}

/** For a roll of 80 mm, whose printers reach 72. */
function Ticket(props: Props) {
  const { document } = props;
  const { currency } = document;
  return (
    <article className="mx-auto w-[72mm] py-[3mm] text-[9pt] leading-snug">
      <header className="text-center">
        <Logo src={props.logo} className="mx-auto mb-1 max-h-[18mm] max-w-full" />
        <Issuer {...props} withRuc />
        <Rule />
        <Title document={document} />
      </header>
      <Rule />
      <Facts rows={factsOf(props)} className="grid grid-cols-[auto_1fr] gap-x-2" />
      <Rule />
      <ul className="grid gap-1 tabular-nums">
        {document.lines.map((line) => (
          <li key={line.position} className="min-w-0">
            <p className="wrap-anywhere">{line.description}</p>
            <p className="flex justify-between gap-2">
              <span>
                {formatQuantity(line.quantity)} {line.unitName} × {formatUnitPrice(line.unitPrice, currency)}
              </span>
              <span className="shrink-0">{formatMoney(line.total, currency)}</span>
            </p>
          </li>
        ))}
      </ul>
      <Rule />
      <Totals document={document} />
      <div className="mt-2">
        <Words document={document} />
        <Instalments document={document} />
      </div>
      <footer className="mt-2 text-center">
        <Qr {...props} className="mx-auto size-[40mm]" />
        <Legal {...props} />
      </footer>
    </article>
  );
}

const Rule = () => <div className="my-1.5 border-black border-t border-dashed" />;

const Logo = ({ src, className }: { src?: string; className: string }) =>
  // biome-ignore lint/performance/noImgElement: a data URL, there is nothing to optimize.
  src ? <img src={src} alt="" className={`object-contain ${className}`} /> : null;

function Issuer({ document: { issuer }, phone, withRuc = false }: Props & { withRuc?: boolean }) {
  const address = formatAddress(issuer);
  return (
    <div className="min-w-0 wrap-anywhere">
      <p className="font-bold text-[1.2em]">{issuer.name}</p>
      {withRuc ? <p className="tabular-nums">RUC {issuer.ruc}</p> : null}
      {address ? <p>{address}</p> : null}
      {phone ? <p>Tel. {phone}</p> : null}
    </div>
  );
}

const Title = ({ document }: { document: PrintableDocument }) => (
  <>
    <p className="my-1 font-bold text-[1.15em] uppercase">{PRINTED_TYPES[document.type]}</p>
    <p className="font-bold text-[1.15em] tabular-nums">{documentNumber(document)}</p>
  </>
);

type Fact = [label: string, value: ReactNode];
const Facts = ({ rows, className }: { rows: Fact[]; className: string }) => (
  <dl className={className}>
    {rows.map(([label, value]) => (
      <Fragment key={label}>
        <dt className="font-semibold">{label}</dt>
        <dd className="min-w-0 wrap-anywhere">{value}</dd>
      </Fragment>
    ))}
  </dl>
);

function factsOf({ document, seller }: Props): Fact[] {
  const { customer, credits, payment } = document;
  return [
    ["Fecha", formatLimaDateTime(document.issuedAt)],
    ["Cliente", customer?.name ?? "Clientes varios"],
    ...(customer ? [[DOC_TYPES[customer.docType], customer.docNumber] satisfies Fact] : []),
    ...(customer?.address ? [["Dirección", customer.address] satisfies Fact] : []),
    ["Moneda", document.currency === "PEN" ? "Soles" : "Dólares americanos"],
    ...(payment ? [["Forma de pago", CONDITIONS[payment.condition]] satisfies Fact] : []),
    ...(credits
      ? [["Modifica", `${credits.series}-${credits.number}`] satisfies Fact, ["Motivo", credits.reason] satisfies Fact]
      : []),
    ...(seller ? [["Vendedor", seller] satisfies Fact] : []),
  ];
}

function Totals({ document, className = "" }: { document: PrintableDocument; className?: string }) {
  const rows: Fact[] = [
    ["Gravado", document.taxed],
    ["Exonerado", document.exempt],
    ["Inafecto", document.unaffected],
    [`IGV (${Number(document.igvPercentage)} %)`, document.igv],
  ];
  return (
    <dl className={`shrink-0 tabular-nums ${className}`}>
      {rows
        .filter(([label, amount]) => Number(amount) > 0 || (label !== "Exonerado" && label !== "Inafecto"))
        .map(([label, amount]) => (
          <div key={label} className="flex justify-between gap-4">
            <dt>{label}</dt>
            <dd>{formatMoney(amount as string, document.currency)}</dd>
          </div>
        ))}
      <div className="mt-1 flex justify-between gap-4 border-black border-t pt-1 font-bold text-[1.2em]">
        <dt>Importe total</dt>
        <dd>{formatMoney(document.total, document.currency)}</dd>
      </div>
    </dl>
  );
}

const Words = ({ document }: { document: PrintableDocument }) => (
  <p>{amountInWords(document.total, document.currency)}</p>
);

function Instalments({ document: { payment, currency } }: { document: PrintableDocument }) {
  if (!payment || payment.instalments.length === 0) return null;
  return (
    <div className="mt-2 tabular-nums">
      <p className="font-semibold">Cuotas</p>
      <ol>
        {payment.instalments.map(({ dueDate, amount }, index) => (
          <li key={dueDate}>
            {index + 1}. Vence el {formatDate(dueDate)}: {formatMoney(amount, currency)}
          </li>
        ))}
      </ol>
    </div>
  );
}

const Qr = ({ document, hash, className }: Props & { className: string }) => (
  <QrCode value={qrText(document, hash)} label="Código QR del comprobante" className={`shrink-0 ${className}`} />
);

const Legal = ({ document, hash }: Props) => (
  <div className="min-w-0 text-[0.9em]">
    <p>Representación impresa de la {PRINTED_TYPES[document.type].toLowerCase()}.</p>
    <p className="break-all">Resumen: {hash}</p>
  </div>
);
