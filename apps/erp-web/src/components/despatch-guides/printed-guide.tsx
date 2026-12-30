import type { DespatchGuide } from "@ticketya/erp-api/schemas/despatch-guides";
import { formatLimaDateTime } from "@ticketya/shared";
import { type Fact, Facts, Issuer, Logo, Rule } from "@/components/printing/parts";
import type { Paper } from "@/components/printing/print-job";
import { QrCode } from "@/components/qr-code";
import { formatQuantity } from "@/lib/amounts";
import { formatDate } from "@/lib/dates";
import { documentNumber } from "@/lib/document-status";
import { DRIVER_IDS, describeTransport, formatWeight } from "@/lib/guides";
import { DOC_TYPES, formatAddress } from "@/lib/parties";
import { PRINTED_TYPES } from "@/lib/printed-document";

interface Props {
  guide: DespatchGuide;
  /** What SUNAT gave for its QR. Null when it accepted the guide and we never got its answer whole. */
  qr: string | null;
  logo?: string;
  phone?: string | null;
}

/** What travels with the goods. Black on white, and only with what the guide had when it was issued. */
export const PrintedGuide = ({ paper, ...props }: Props & { paper: Paper }) =>
  paper === "a4" ? <Sheet {...props} /> : <Ticket {...props} />;

function Sheet(props: Props) {
  const { guide } = props;
  const grid = "grid grid-cols-[auto_1fr] content-start gap-x-4 gap-y-0.5";
  return (
    <article className="w-[186mm] text-[9.5pt] leading-snug">
      <header className="flex items-start gap-6">
        <div className="flex min-w-0 flex-1 items-start gap-4">
          <Logo src={props.logo} className="max-h-[24mm] max-w-[45mm]" />
          <Issuer document={guide} phone={props.phone} />
        </div>
        <div className="w-[62mm] shrink-0 border border-black px-3 py-4 text-center">
          <p className="tabular-nums">RUC {guide.issuer.ruc}</p>
          <Title guide={guide} />
        </div>
      </header>
      <Facts rows={shipmentOf(guide)} className={`mt-5 ${grid}`} />
      <Facts rows={transportOf(guide)} className={`mt-3 border-black border-t pt-3 ${grid}`} />
      <table className="mt-5 w-full border-collapse">
        <thead>
          <tr className="border-black border-y text-left">
            <th className="py-1.5 pr-3 font-semibold">Código</th>
            <th className="py-1.5 pr-3 font-semibold">Descripción</th>
            <th className="py-1.5 pr-3 text-right font-semibold">Cantidad</th>
            <th className="py-1.5 font-semibold">Unidad</th>
          </tr>
        </thead>
        <tbody>
          {guide.lines.map((line) => (
            <tr key={line.position} className="break-inside-avoid border-neutral-300 border-b align-top tabular-nums">
              <td className="min-w-[20mm] wrap-anywhere py-1.5 pr-3">{line.code ?? "—"}</td>
              <td className="w-full wrap-anywhere py-1.5 pr-3">{line.description}</td>
              <td className="py-1.5 pr-3 text-right">{formatQuantity(line.quantity)}</td>
              <td className="whitespace-nowrap py-1.5">{line.unitName}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <footer className="mt-6 flex break-inside-avoid items-center gap-4">
        <Qr qr={props.qr} className="size-[40mm] shrink-0" />
        <Legal {...props} />
      </footer>
    </article>
  );
}

/** For a roll of 80 mm, whose printers reach 72. */
function Ticket(props: Props) {
  const { guide } = props;
  const grid = "grid grid-cols-[auto_1fr] gap-x-2";
  return (
    <article className="mx-auto w-[72mm] py-[3mm] text-[9pt] leading-snug">
      <header className="text-center">
        <Logo src={props.logo} className="mx-auto mb-1 max-h-[18mm] max-w-full" />
        <Issuer document={guide} phone={props.phone} withRuc />
        <Rule />
        <Title guide={guide} />
      </header>
      <Rule />
      <Facts rows={shipmentOf(guide)} className={grid} />
      <Rule />
      <Facts rows={transportOf(guide)} className={grid} />
      <Rule />
      <ul className="grid gap-1 tabular-nums">
        {guide.lines.map((line) => (
          <li key={line.position} className="min-w-0">
            <p className="wrap-anywhere">{line.description}</p>
            <p>
              {formatQuantity(line.quantity)} {line.unitName}
              {line.code ? ` · ${line.code}` : ""}
            </p>
          </li>
        ))}
      </ul>
      <Rule />
      <footer className="mt-2 text-center">
        <Qr qr={props.qr} className="mx-auto size-[48mm]" />
        <Legal {...props} />
      </footer>
    </article>
  );
}

const Title = ({ guide }: Pick<Props, "guide">) => (
  <>
    <p className="my-1 font-bold text-[1.15em] uppercase">Guía de remisión electrónica remitente</p>
    <p className="font-bold text-[1.15em] tabular-nums">{documentNumber(guide)}</p>
  </>
);

const REASONS = { sale: "Venta", branch_transfer: "Traslado entre establecimientos de la misma empresa" } as const;

function shipmentOf(guide: DespatchGuide): Fact[] {
  const { recipient, reason, salesDocument } = guide;
  return [
    ["Emisión", formatLimaDateTime(guide.issuedAt)],
    ["Destinatario", recipient.name],
    [DOC_TYPES[recipient.docType], recipient.docNumber],
    ["Motivo", reason.kind === "other" ? `Otros: ${reason.description}` : REASONS[reason.kind]],
    ...(salesDocument ? [[PRINTED_TYPES[salesDocument.type], documentNumber(salesDocument)] satisfies Fact] : []),
    ["Partida", formatAddress(guide.origin)],
    ["Llegada", formatAddress(guide.destination)],
    ...(guide.note ? [["Nota", guide.note] satisfies Fact] : []),
  ];
}

function transportOf(guide: DespatchGuide): Fact[] {
  const { transport } = guide;
  const rows: Fact[] = [
    [transport.kind === "public" ? "Entrega al transportista" : "Inicio del traslado", formatDate(guide.transportDate)],
    ["Peso bruto total", formatWeight(guide.grossWeight)],
    ["Bultos", formatQuantity(String(guide.packages))],
    [
      "Transporte",
      transport.kind === "public"
        ? "Público"
        : transport.kind === "private"
          ? "Privado"
          : `Privado: ${describeTransport(guide).toLowerCase()}`,
    ],
  ];
  if (transport.kind === "private") {
    const { driver } = transport;
    rows.push(
      ["Placa", transport.plate],
      ["Conductor", `${driver.firstNames} ${driver.lastNames}`],
      [DRIVER_IDS[driver.idType], driver.idNumber],
      ["Licencia", driver.licence],
    );
  }
  if (transport.kind === "public") {
    const { carrier } = transport;
    rows.push(["Transportista", carrier.name], ["RUC", carrier.ruc]);
    if (carrier.mtcNumber) rows.push(["Registro MTC", carrier.mtcNumber]);
  }
  return rows;
}

const Qr = ({ qr, className }: { qr: string | null; className: string }) =>
  qr ? <QrCode value={qr} label="Código QR de la guía" className={className} /> : null;

const Legal = ({ guide, qr }: Props) => (
  <div className="min-w-0 text-[0.9em]">
    <p>Representación impresa de la guía de remisión electrónica remitente.</p>
    <p>
      {qr
        ? "Muestra este código QR si te lo piden en el camino."
        : `Sin código QR. Si te lo piden en el camino, indica el RUC ${guide.issuer.ruc} y la guía ${documentNumber(guide)}.`}
    </p>
  </div>
);
