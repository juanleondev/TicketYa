import { type Database, schema } from "@ticketya/erp-db";
import { toLimaDateString } from "@ticketya/shared";
import { and, asc, eq } from "drizzle-orm";
import { lastDayOf } from "../einvoicing/sending";
import type { BranchAccess } from "../lib/branch-access";
import { fail } from "../lib/errors";
import type { Write } from "../lib/write";
import { type Delivery, isDeliverable } from "../schemas/document-deliveries";
import { hasOpenVoid } from "./credit-notes";

const { documentDelivery, salesDocument } = schema;
const NOT_FOUND = "Comprobante no encontrado.";

const toResponse = ({ id, method, createdAt, deliveredBy }: typeof documentDelivery.$inferSelect): Delivery => ({
  id,
  method,
  at: createdAt.toISOString(),
  by: deliveredBy,
});

type Deliverable = Pick<typeof salesDocument.$inferSelect, "id" | "status" | "type" | "issueDate">;

/** Why it cannot be given to the customer now: it is `invalid`, or somebody asked to `void` it. Lock it first. */
export async function whyNotDeliverable(
  { tx, tenantId }: Pick<Write, "tx" | "tenantId">,
  document: Deliverable,
): Promise<"invalid" | "void" | null> {
  // Sent now, it would no longer be valid.
  const late = document.status !== "accepted" && lastDayOf(document) < toLimaDateString(new Date());
  if (late || !isDeliverable(document.status)) return "invalid";
  return (await hasOpenVoid(tx, tenantId, document.id)) ? "void" : null;
}

/**
 * Saved before the paper comes out. Whoever may read the document may give it, also in a branch where they change
 * nothing. The document is locked: whoever voids it does the same, and then looks here.
 */
export async function addDelivery(
  w: Write,
  documentId: string,
  { method }: Pick<Delivery, "method">,
): Promise<Delivery> {
  const { tx, tenantId, branches } = w;
  const [document] = await tx
    .select({
      id: salesDocument.id,
      status: salesDocument.status,
      type: salesDocument.type,
      issueDate: salesDocument.issueDate,
    })
    .from(salesDocument)
    .where(
      and(
        eq(salesDocument.tenantId, tenantId),
        eq(salesDocument.id, documentId),
        branches.where(salesDocument.branchId),
      ),
    )
    .for("no key update");
  if (!document) fail(404, NOT_FOUND);
  const problem = await whyNotDeliverable(w, document);
  if (problem === "invalid") {
    fail(409, "Este comprobante ya no se puede entregar. Actualiza la página para ver qué pasó.");
  }
  if (problem === "void") {
    fail(409, "Este comprobante tiene una anulación en curso, así que no se puede entregar.");
  }
  return saveDelivery(w, documentId, method);
}

/** The document must be locked and deliverable. */
export async function saveDelivery(
  { tx, tenantId, userId, audit }: Pick<Write, "tx" | "tenantId" | "userId" | "audit">,
  documentId: string,
  method: Delivery["method"],
): Promise<Delivery> {
  const [row] = await tx
    .insert(documentDelivery)
    .values({ tenantId, documentId, method, deliveredBy: userId })
    .returning();
  if (!row) throw new Error("The delivery was not inserted");
  await audit({
    action: method === "link" ? "sales_document.link_made" : "sales_document.delivered",
    entity: "sales_document",
    entityId: documentId,
    after: method === "link" ? undefined : { paper: method },
  });
  return toResponse(row);
}

export async function listDeliveries(
  db: Pick<Database, "select">,
  tenantId: string,
  branches: BranchAccess,
  documentId: string,
): Promise<Delivery[]> {
  const rows = await db
    .select({ delivery: documentDelivery })
    .from(salesDocument)
    .leftJoin(
      documentDelivery,
      and(eq(documentDelivery.tenantId, salesDocument.tenantId), eq(documentDelivery.documentId, salesDocument.id)),
    )
    .where(
      and(
        eq(salesDocument.tenantId, tenantId),
        eq(salesDocument.id, documentId),
        branches.where(salesDocument.branchId),
      ),
    )
    .orderBy(asc(documentDelivery.id));
  if (rows.length === 0) fail(404, NOT_FOUND);
  return rows.flatMap(({ delivery }) => (delivery ? [toResponse(delivery)] : []));
}
