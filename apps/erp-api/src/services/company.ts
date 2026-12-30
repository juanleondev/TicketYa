import { type Database, schema, type Transaction } from "@ticketya/erp-db";
import { and, eq, isNull } from "drizzle-orm";
import { fail, isUniqueViolation } from "../lib/errors";
import { lockRow } from "../lib/transaction";
import type { Write } from "../lib/write";
import type { CompanyResponse, CreateCompanyRequest, UpdateCompanyRequest } from "../schemas/company";

const { company } = schema;
type Company = typeof company.$inferSelect;

const NOT_FOUND = "Todavía no registras los datos de tu empresa.";

function toResponse({ id, ruc, legalName }: Company): CompanyResponse["company"] {
  return { id, ruc, legalName };
}

async function findCompany(db: Pick<Database, "select">, tenantId: string): Promise<Company> {
  const [row] = await db
    .select()
    .from(company)
    .where(and(eq(company.tenantId, tenantId), isNull(company.deletedAt)));
  return row ?? fail(404, NOT_FOUND);
}

export async function getCompany(db: Database, tenantId: string) {
  return toResponse(await findCompany(db, tenantId));
}

export async function createCompany({ tx, tenantId, audit }: Write, input: CreateCompanyRequest) {
  const [row] = await tx
    .insert(company)
    .values({ ...input, tenantId })
    .returning()
    .catch((error) => {
      if (isUniqueViolation(error, "company_tenant_key")) fail(409, "Tu empresa ya está registrada.");
      throw error;
    });
  if (!row) throw new Error("The company was not inserted");
  await audit({ action: "company.created", entity: "company", entityId: row.id, after: row });
  return toResponse(row);
}

/** Locks the company of the tenant until the transaction ends. */
export async function lockCompany(tx: Transaction, tenantId: string): Promise<Company> {
  const { id } = await findCompany(tx, tenantId);
  // What was read above may be out of date.
  return lockRow(tx, company, tenantId, id, NOT_FOUND);
}

export async function updateCompany({ tx, tenantId, audit }: Write, input: UpdateCompanyRequest) {
  const before = await lockCompany(tx, tenantId);
  const { id } = before;
  const [after] = await tx.update(company).set(input).where(eq(company.id, id)).returning();
  if (!after) throw new Error("The company was not updated");
  await audit({ action: "company.updated", entity: "company", entityId: id, before, after });
  return toResponse(after);
}
