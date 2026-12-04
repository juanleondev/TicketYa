import type { CashVoucherData } from "@/lib/pos/cash";
import { Divider, Row, TicketHeader, TicketPaper } from "./ticket";

/** Printed voucher of a cash movement, same paper and header as the sale note ticket. */
export function CashVoucher({ data }: { data: CashVoucherData }) {
  return (
    <TicketPaper width={data.width}>
      <TicketHeader data={data} />
      <Divider />
      <div className="text-center">
        <p className="font-bold">{data.title}</p>
        <p>{data.reason}</p>
      </div>
      <Divider />
      <Row label="Fecha:" value={data.occurredAt} />
      {data.registerName && <Row label="Caja:" value={data.registerName} />}
      {data.sellerName && <Row label="Vendedor:" value={data.sellerName} />}
      {data.counterparty && (
        <div>
          <p>{data.counterparty.label}:</p>
          <p className="break-words">{data.counterparty.name}</p>
        </div>
      )}
      {data.note && (
        <div>
          <p>Nota:</p>
          <p className="break-words">{data.note}</p>
        </div>
      )}
      <Divider />
      <Row label="MONTO" value={data.amount} strong />
      {data.signature && (
        <div className="mt-[10mm] text-center">
          <div className="border-black border-t" />
          <p>{data.signature.label}</p>
          {data.signature.name && <p className="break-words">{data.signature.name}</p>}
        </div>
      )}
      <Divider />
      <footer className="text-center">
        <p className="text-[0.9em]">Documento interno, no válido como comprobante de pago</p>
      </footer>
    </TicketPaper>
  );
}
