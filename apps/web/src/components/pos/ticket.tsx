import type { TicketWidth } from "@ticketya/shared";
import type { ReactNode } from "react";
import type { TicketData } from "@/lib/pos/ticket";

// Printable width inside the paper's hardware margins.
const CONTENT_WIDTH = { "58": "48mm", "80": "72mm" } as const;

export function Row({ label, value, strong }: { label: ReactNode; value: ReactNode; strong?: boolean }) {
  return (
    <div className={strong ? "flex justify-between gap-2 font-bold text-[1.15em]" : "flex justify-between gap-2"}>
      <span className="min-w-0 break-words">{label}</span>
      <span className="shrink-0 tabular-nums">{value}</span>
    </div>
  );
}

export const Divider = () => <div className="my-1.5 border-black border-t border-dashed" />;

/** Thermal paper (58/80 mm). Plain black on white so it prints the same everywhere. */
export function TicketPaper({ width, children }: { width: TicketWidth; children: ReactNode }) {
  return (
    <div
      className="bg-white px-[2mm] py-[3mm] font-mono text-black leading-snug"
      style={{ width: CONTENT_WIDTH[width], fontSize: width === "58" ? "10px" : "12px" }}
    >
      {children}
    </div>
  );
}

/** Logo and business data at the top of every printed document. */
export function TicketHeader({
  data,
}: {
  data: Pick<TicketData, "logoDataUrl" | "businessName" | "ruc" | "address" | "phone">;
}) {
  return (
    <header className="text-center">
      {data.logoDataUrl && (
        // biome-ignore lint/performance/noImgElement: data URL cached for offline printing; next/image does not apply.
        <img src={data.logoDataUrl} alt="" className="mx-auto mb-1 max-h-[18mm] max-w-full object-contain" />
      )}
      <p className="font-bold text-[1.2em] uppercase">{data.businessName}</p>
      {data.ruc && <p>RUC {data.ruc}</p>}
      {data.address && <p>{data.address}</p>}
      {data.phone && <p>Tel. {data.phone}</p>}
    </header>
  );
}

/** Thermal ticket of a sale note. */
export function Ticket({ data }: { data: TicketData }) {
  return (
    <TicketPaper width={data.width}>
      <TicketHeader data={data} />
      <Divider />
      <div className="text-center">
        <p className="font-bold">NOTA DE VENTA</p>
        <p className="font-bold">{data.number}</p>
      </div>
      <Divider />
      <Row label="Fecha:" value={data.issuedAt} />
      {data.sellerName && <Row label="Vendedor:" value={data.sellerName} />}
      {data.customer && (
        <div>
          <p>Cliente:</p>
          {data.customer.name && <p className="break-words">{data.customer.name}</p>}
          {data.customer.document && <p>{data.customer.document}</p>}
        </div>
      )}
      <Divider />
      <ul className="space-y-1">
        {data.items.map((item) => (
          <li key={item.id}>
            <p className="break-words">{item.description}</p>
            <Row label={item.detail} value={item.total} />
            {item.discount && <Row label="Descuento" value={item.discount} />}
          </li>
        ))}
      </ul>
      <Divider />
      <Row label="Subtotal" value={data.subtotal} />
      {data.discount && <Row label="Descuentos" value={data.discount} />}
      <Row label="TOTAL" value={data.total} strong />
      {data.payments.length > 0 && (
        <>
          <Divider />
          {data.payments.map((payment) => (
            <div key={payment.id}>
              <Row label={payment.name} value={payment.amount} />
              {payment.reference && <p className="pl-2">Op. {payment.reference}</p>}
            </div>
          ))}
          {data.tendered && <Row label="Recibido" value={data.tendered} />}
          {data.change && <Row label="Vuelto" value={data.change} />}
        </>
      )}
      <Divider />
      <footer className="space-y-1 text-center">
        {data.requestedDocument && (
          <p className="font-bold">
            {data.requestedDocument} solicitada. Número de esta nota: {data.number}
          </p>
        )}
        {data.footer && <p className="whitespace-pre-line">{data.footer}</p>}
        <p className="text-[0.9em]">Documento no válido como comprobante de pago</p>
      </footer>
    </TicketPaper>
  );
}
