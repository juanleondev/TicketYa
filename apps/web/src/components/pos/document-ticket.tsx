import { QrCode } from "@/components/companion/qr-code";
import type { DocumentTicketData } from "@/lib/pos/document-ticket";
import { Divider, Row, TicketHeader, TicketPaper } from "./ticket";

/** Thermal paper of a boleta or factura, with what SUNAT requires. */
export function DocumentTicket({ data }: { data: DocumentTicketData }) {
  return (
    <TicketPaper width={data.width}>
      <TicketHeader data={data} />
      <Divider />
      <div className="text-center font-bold">
        <p className="uppercase">{data.title}</p>
        <p className="text-[1.15em]">{data.number}</p>
      </div>
      <Divider />
      {data.facts.map(([label, value]) => (
        <p key={label} className="break-words">
          {label}: {value}
        </p>
      ))}
      <Divider />
      <ul className="space-y-1">
        {data.items.map((item) => (
          <li key={item.id}>
            <p className="break-words">{item.description}</p>
            <Row label={item.detail} value={item.total} />
          </li>
        ))}
      </ul>
      <Divider />
      {data.amounts.map(([label, value]) => (
        <Row key={label} label={label} value={value} />
      ))}
      <Row label="TOTAL" value={data.total} strong />
      <p className="mt-1">{data.words}</p>
      <footer className="mt-2 space-y-1 text-center">
        <QrCode paper value={data.qrText} label="Código QR del comprobante" className="mx-auto size-[36mm]" />
        <p className="text-[0.9em]">Representación impresa de la {data.title.toLowerCase()}.</p>
        <p className="break-all text-[0.9em]">Resumen: {data.hash}</p>
        {data.footer && <p className="whitespace-pre-line">{data.footer}</p>}
      </footer>
    </TicketPaper>
  );
}
