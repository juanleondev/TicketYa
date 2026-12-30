import type { PrintDocumentAnswer } from "@ticketya/contracts";
import { type Database, schema } from "@ticketya/db";
import { and, eq } from "drizzle-orm";
import { printErpDocument } from "../connectors/erp-provider";
import { fail } from "../lib/errors";
import type { Bindings } from "../types";
import { isErpAvailable } from "./erp-catalog";

const { domainEvent, member, saleNote } = schema;

const LEFT_OUT = "Esta venta no se envió al ERP, así que no tiene comprobante.";
/** Sales that the ERP does not have, and will not have until someone decides it. */
const HELD = {
  review: "Un administrador todavía tiene que decidir si esta venta se envía al ERP.",
  left_out: LEFT_OUT,
  skipped: LEFT_OUT,
};

/** The seller is waiting with the customer. */
const PRINT_TIMEOUT_MS = 5000;

/** `unavailable`: the ERP did not answer in time. It may have saved that the customer got it, so ask again. */
export type SaleDocumentPrintResponse = PrintDocumentAnswer | { status: "unavailable" };

interface PrintRequest {
  tenantId: string;
  saleNoteId: string;
  /** Who gives it to the customer. */
  userId: string;
  /** Only when this register made the sale. Without it, any of the business: for its panel. */
  registerId?: string;
  /** Only to look at it, without giving it. */
  preview?: boolean;
  /** Only to know whether it can be printed, without its paper. */
  onlyCheck?: boolean;
}

/** The boleta or factura of a sale. The ERP keeps when it was given. */
export async function printSaleDocument(
  env: Pick<Bindings, "INGEST_QUEUE" | "ERP_CATALOG" | "ERP_SERVICE_SECRET">,
  db: Database,
  { tenantId, registerId, saleNoteId, userId, preview = false, onlyCheck }: PrintRequest,
): Promise<SaleDocumentPrintResponse> {
  const [note] = await db
    .select({ status: saleNote.status, requestedDocument: saleNote.requestedDocument })
    .from(saleNote)
    .where(
      and(
        eq(saleNote.tenantId, tenantId),
        eq(saleNote.id, saleNoteId),
        registerId === undefined ? undefined : eq(saleNote.registerId, registerId),
      ),
    );
  if (!note) {
    fail(
      404,
      registerId ? "Esta nota no es de esta caja, o todavía no se sincroniza." : "Nota de venta no encontrada.",
    );
  }
  if (!note.requestedDocument) fail(409, "En esta venta no se pidió boleta ni factura.");
  if (note.status === "voided") {
    return { status: "refused", reason: "Esta venta está anulada, así que su comprobante no se entrega." };
  }
  const [seller] = await db
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.organizationId, tenantId), eq(member.userId, userId)));
  // Not a 403: the register takes it as being deactivated.
  if (!seller) fail(409, "Este vendedor ya no es del negocio. Otro vendedor tiene que imprimirlo.");
  if (!(await isErpAvailable(env, db, tenantId))) return { status: "unavailable" };
  const [event] = await db
    .select({ hold: domainEvent.deliveryHold })
    .from(domainEvent)
    .where(
      and(
        eq(domainEvent.tenantId, tenantId),
        eq(domainEvent.aggregateId, saleNoteId),
        eq(domainEvent.type, "sale_note.issued"),
      ),
    );
  if (event?.hold) return { status: "refused", reason: HELD[event.hold] };
  try {
    return await printErpDocument(
      { env },
      { tenantId, saleNoteId, userId, onlyCheck },
      { preview, timeoutMs: PRINT_TIMEOUT_MS },
    );
  } catch (error) {
    console.error("The ERP did not give a document to print", { tenantId, saleNoteId, error });
    return { status: "unavailable" };
  }
}
