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
export type PosPrintDocumentResponse = PrintDocumentAnswer | { status: "unavailable" };

/** The boleta or factura of a sale, only for the register that made it. The ERP keeps when it was given. */
export async function printSaleDocument(
  env: Pick<Bindings, "INGEST_QUEUE" | "ERP_CATALOG" | "ERP_SERVICE_SECRET">,
  db: Database,
  {
    tenantId,
    registerId,
    saleNoteId,
    sellerId,
    onlyCheck,
  }: Record<"tenantId" | "registerId" | "saleNoteId" | "sellerId", string> & { onlyCheck?: boolean },
): Promise<PosPrintDocumentResponse> {
  const [note] = await db
    .select({ status: saleNote.status, requestedDocument: saleNote.requestedDocument })
    .from(saleNote)
    .where(and(eq(saleNote.tenantId, tenantId), eq(saleNote.registerId, registerId), eq(saleNote.id, saleNoteId)));
  if (!note) fail(404, "Esta nota no es de esta caja, o todavía no se sincroniza.");
  if (!note.requestedDocument) fail(409, "En esta venta no se pidió boleta ni factura.");
  if (note.status === "voided") {
    return { status: "refused", reason: "Esta venta está anulada, así que su comprobante no se entrega." };
  }
  const [seller] = await db
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.organizationId, tenantId), eq(member.userId, sellerId)));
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
    return await printErpDocument({ env }, { tenantId, saleNoteId, userId: sellerId, onlyCheck }, PRINT_TIMEOUT_MS);
  } catch (error) {
    console.error("The ERP did not give a document to print", { tenantId, saleNoteId, error });
    return { status: "unavailable" };
  }
}
