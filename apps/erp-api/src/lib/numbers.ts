import { schema } from "@ticketya/erp-db";
import { eq, max } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import type { Write } from "./write";

const { company } = schema;

/**
 * 1, 2, 3… for the internal documents of a company, such as transfers. The numbers SUNAT sees come from
 * `takeNumber`. Under a lock on the company, so two never get the same: call it last, like `takeNumber`.
 */
export async function nextNumber(
  { tx, tenantId }: Pick<Write, "tx" | "tenantId">,
  table: PgTable & { tenantId: PgColumn; number: PgColumn },
): Promise<number> {
  await tx.select({ id: company.id }).from(company).where(eq(company.tenantId, tenantId)).for("no key update");
  const [last] = await tx
    .select({ number: max(table.number) })
    .from(table as PgTable)
    .where(eq(table.tenantId, tenantId));
  return Number(last?.number ?? 0) + 1;
}
