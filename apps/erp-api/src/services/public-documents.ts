import { type Database, schema } from "@ticketya/erp-db";
import { and, eq, isNull } from "drizzle-orm";
import { systemBranches } from "../lib/branch-access";
import { fail } from "../lib/errors";
import { inSnapshot } from "../lib/transaction";
import { type PublicDocumentResponse, printableDocumentSchema } from "../schemas/document-links";
import { getLogo } from "./company";
import { whyNotDeliverable } from "./document-deliveries";
import { readSalesDocument, toResponse } from "./sales-documents";
import { getDocumentSending, getSentFile } from "./sunat-sending";

const { branch, companyLogo, documentLink } = schema;

/**
 * The document of a link, for whoever has it: the token is all the access they need, and all they get is that document.
 * Never one that is not valid, or that SUNAT may never take.
 */
async function open(db: Database, token: string) {
  const [link] = await db
    .select({ tenantId: documentLink.tenantId, documentId: documentLink.documentId })
    .from(documentLink)
    .where(and(eq(documentLink.token, token), isNull(documentLink.deletedAt)));
  if (!link) fail(404, "Este enlace no existe o ya no funciona. Pide otro al negocio que te lo envió.");
  const { tenantId, documentId } = link;
  const { saved, problem } = await inSnapshot(db, async (tx) => {
    const saved = await readSalesDocument(tx, tenantId, systemBranches(), documentId);
    return { saved, problem: await whyNotDeliverable({ tx, tenantId }, saved.document) };
  });
  if (problem) {
    fail(409, "Este comprobante no está disponible. Consulta con el negocio que te lo envió.");
  }
  return { ...link, saved };
}

export async function getPublicDocument(db: Database, token: string): Promise<PublicDocumentResponse> {
  const { tenantId, documentId, saved } = await open(db, token);
  const { hash } = await getDocumentSending(db, tenantId, systemBranches(), documentId);
  const [place] = await db
    .select({ phone: branch.phone })
    .from(branch)
    .where(and(eq(branch.tenantId, tenantId), eq(branch.id, saved.document.branchId)));
  const [logo] = await db
    .select({ id: companyLogo.id })
    .from(companyLogo)
    .where(and(eq(companyLogo.tenantId, tenantId), isNull(companyLogo.deletedAt)));
  return {
    document: printableDocumentSchema.parse(toResponse(saved)),
    accepted: saved.document.status === "accepted",
    hash,
    phone: place?.phone ?? null,
    hasLogo: logo !== undefined,
  };
}

export async function getPublicXml(db: Database, token: string) {
  const { tenantId, documentId } = await open(db, token);
  return getSentFile(db, tenantId, systemBranches(), documentId);
}

export async function getPublicLogo(db: Database, token: string) {
  const { tenantId } = await open(db, token);
  return getLogo(db, tenantId);
}
