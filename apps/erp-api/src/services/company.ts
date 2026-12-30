import { type Database, schema } from "@ticketya/erp-db";
import { and, eq, isNull } from "drizzle-orm";
import { conflicts, fail } from "../lib/errors";
import { lockRow } from "../lib/transaction";
import type { Write } from "../lib/write";
import type { CompanyResponse, CreateCompanyRequest, LogoRequest, UpdateCompanyRequest } from "../schemas/company";
import { createBranch } from "./branches";
import { hasIssued } from "./document-series";
import { addInitialIgvRate } from "./igv-rates";
import { addDefaultUnits } from "./product-catalogs";

const { company, companyLogo } = schema;
type Company = typeof company.$inferSelect;
type Reader = Pick<Database, "select">;

const NOT_FOUND = "Todavía no registras los datos de tu empresa.";
const NO_LOGO = "Tu empresa no tiene logo.";

const currentLogo = (tenantId: string) => and(eq(companyLogo.tenantId, tenantId), isNull(companyLogo.deletedAt));

async function toResponse(db: Reader, row: Company): Promise<CompanyResponse["company"]> {
  const { id, ruc, legalName, address, ubigeo, allowNegativeStock, tenantId } = row;
  const [logo] = await db.select({ id: companyLogo.id }).from(companyLogo).where(currentLogo(tenantId));
  return { id, ruc, legalName, address, ubigeo, allowNegativeStock, logoId: logo?.id ?? null };
}

async function findCompany(db: Reader, tenantId: string): Promise<Company> {
  const [row] = await db
    .select()
    .from(company)
    .where(and(eq(company.tenantId, tenantId), isNull(company.deletedAt)));
  return row ?? fail(404, NOT_FOUND);
}

/** Locks the company, so that changes to it and its logo go one at a time. */
export async function lockCompany({ tx, tenantId }: Write): Promise<Company> {
  const { id } = await findCompany(tx, tenantId);
  // What was read above may be out of date; the locked row is not.
  return lockRow(tx, company, tenantId, id, NOT_FOUND);
}

export async function getCompany(db: Database, tenantId: string) {
  return toResponse(db, await findCompany(db, tenantId));
}

/** The company ready to work: with its first branch, a warehouse, series, the IGV rate and units. */
export async function createCompany(w: Write, input: CreateCompanyRequest) {
  const { tx, tenantId, audit } = w;
  const [row] = await tx
    .insert(company)
    .values({ ...input, tenantId })
    .returning()
    .catch(conflicts({ company_tenant_key: "Tu empresa ya está registrada." }));
  if (!row) throw new Error("The company was not inserted");
  await audit({ action: "company.created", entity: "company", entityId: row.id, after: row });
  await addInitialIgvRate(w);
  await addDefaultUnits(w);
  const { address, ubigeo } = row;
  await createBranch(w, { name: "Sucursal principal", establishmentCode: "0000", address, ubigeo });
  return toResponse(tx, row);
}

export async function updateCompany(w: Write, input: UpdateCompanyRequest) {
  const { tx, audit } = w;
  const before = await lockCompany(w);
  if (input.ruc !== undefined && input.ruc !== before.ruc && (await hasIssued(tx, w.tenantId))) {
    fail(409, "No puedes cambiar el RUC: tu empresa ya emitió comprobantes.");
  }
  const [after] = await tx.update(company).set(input).where(eq(company.id, before.id)).returning();
  if (!after) throw new Error("The company was not updated");
  await audit({ action: "company.updated", entity: "company", entityId: before.id, before, after });
  return toResponse(tx, after);
}

export async function getLogo(db: Database, tenantId: string) {
  const [logo] = await db.select().from(companyLogo).where(currentLogo(tenantId));
  return logo ?? fail(404, NO_LOGO);
}

/** Hides the current logo; its row and file stay. Returns null when there is none. */
async function retireLogo({ tx, tenantId, userId, audit }: Write) {
  const [old] = await tx
    .update(companyLogo)
    .set({ deletedAt: new Date(), deletedBy: userId })
    .where(currentLogo(tenantId))
    .returning({ id: companyLogo.id });
  if (old) await audit({ action: "company_logo.deleted", entity: "company_logo", entityId: old.id });
  return old ?? null;
}

export async function replaceLogo(w: Write, { contentType, data }: LogoRequest) {
  const row = await lockCompany(w);
  await retireLogo(w);
  const file = Buffer.from(data, "base64");
  const [logo] = await w.tx
    .insert(companyLogo)
    .values({ tenantId: w.tenantId, contentType, data: file })
    .returning({ id: companyLogo.id });
  if (!logo) throw new Error("The logo was not inserted");
  // The file itself stays out of the audit log: its row is never deleted.
  const after = { contentType, bytes: file.length };
  await w.audit({ action: "company_logo.created", entity: "company_logo", entityId: logo.id, after });
  return toResponse(w.tx, row);
}

export async function deleteLogo(w: Write) {
  const row = await lockCompany(w);
  if (!(await retireLogo(w))) fail(404, NO_LOGO);
  return toResponse(w.tx, row);
}
