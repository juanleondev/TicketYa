import { type Database, schema } from "@ticketya/erp-db";
import { and, eq, isNull } from "drizzle-orm";
import type { BranchAccess } from "../lib/branch-access";
import { fail } from "../lib/errors";
import type { Write } from "../lib/write";
import type { DocumentLink } from "../schemas/document-links";
import { addDelivery } from "./document-deliveries";

const { documentLink, salesDocument } = schema;

const toResponse = ({ token, createdAt }: Pick<typeof documentLink.$inferSelect, "token" | "createdAt">) => ({
  token,
  at: createdAt.toISOString(),
});

/** What its tokens are signed for, see `lib/secrets.ts`. */
export const LINK_TOKEN = "document_link";

/** The one that works now, or null. */
export async function findLink(
  db: Pick<Database, "select">,
  tenantId: string,
  branches: BranchAccess,
  documentId: string,
): Promise<DocumentLink | null> {
  const [row] = await db
    .select({ link: documentLink })
    .from(salesDocument)
    .leftJoin(
      documentLink,
      and(
        eq(documentLink.tenantId, salesDocument.tenantId),
        eq(documentLink.documentId, salesDocument.id),
        isNull(documentLink.deletedAt),
      ),
    )
    .where(
      and(
        eq(salesDocument.tenantId, tenantId),
        eq(salesDocument.id, documentId),
        branches.where(salesDocument.branchId),
      ),
    );
  if (!row) fail(404, "Comprobante no encontrado.");
  return row.link && toResponse(row.link);
}

/**
 * From here on the customer may have it, so it counts as given: it has the same rules, and is never voided. `isOurs`: one
 * signed with a key that was changed no longer opens, so it makes way for the new one.
 */
export async function createLink(
  w: Write,
  documentId: string,
  token: string,
  isOurs: (token: string) => Promise<boolean>,
): Promise<DocumentLink> {
  // Locks the document, so there is no other link being made.
  await addDelivery(w, documentId, { method: "link" });
  const old = await findLink(w.tx, w.tenantId, w.branches, documentId);
  if (old) {
    if (await isOurs(old.token)) fail(409, "Este comprobante ya tiene un enlace. Actualiza la página.");
    await turnOffLink(w, documentId);
  }
  const [row] = await w.tx.insert(documentLink).values({ tenantId: w.tenantId, documentId, token }).returning();
  if (!row) throw new Error("The link was not inserted");
  return toResponse(row);
}

/** For good: another link of the same document has another token. */
export async function turnOffLink(w: Write, documentId: string): Promise<void> {
  const { tx, tenantId, userId, branches, audit } = w;
  await findLink(tx, tenantId, branches, documentId);
  const [row] = await tx
    .update(documentLink)
    .set({ deletedAt: new Date(), deletedBy: userId })
    .where(
      and(eq(documentLink.tenantId, tenantId), eq(documentLink.documentId, documentId), isNull(documentLink.deletedAt)),
    )
    .returning({ id: documentLink.id });
  if (!row) fail(409, "Este comprobante ya no tiene un enlace. Actualiza la página.");
  await audit({ action: "sales_document.link_turned_off", entity: "sales_document", entityId: documentId });
}
