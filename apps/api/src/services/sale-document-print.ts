import type { PrintDocumentAnswer } from "@ticketya/contracts";
import { type Database, schema } from "@ticketya/db";
import { and, eq } from "drizzle-orm";
import { printErpDocument } from "../connectors/erp-provider";
import { fail } from "../lib/errors";
import type { Bindings } from "../types";
import { isErpAvailable } from "./erp-catalog";

const { member, saleNote } = schema;

/** The seller is waiting with the customer. */
const PRINT_TIMEOUT_MS = 5000;

/** `unavailable`: the ERP did not answer in time. It may have saved that the customer got it, so ask again. */
export type PosPrintDocumentResponse = PrintDocumentAnswer | { status: "unavailable" };

/** The boleta or factura of a sale, only for the register that made it. The ERP keeps when it was given. */
export async function printSaleDocument(
  env: Pick<Bindings, "INGEST_QUEUE" | "ERP_CATALOG" | "ERP_SERVICE_SECRET">,
  db: Database,
  { tenantId, registerId, saleNoteId, sellerId }: Record<"tenantId" | "registerId" | "saleNoteId" | "sellerId", string>,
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
  if (!seller) fail(403, "Este vendedor ya no es del negocio.");
  if (!(await isErpAvailable(env, db, tenantId))) return { status: "unavailable" };
  try {
    return await printErpDocument({ env }, { tenantId, saleNoteId, userId: sellerId }, PRINT_TIMEOUT_MS);
  } catch (error) {
    console.error("The ERP did not give a document to print", { tenantId, saleNoteId, error });
    return { status: "unavailable" };
  }
}
