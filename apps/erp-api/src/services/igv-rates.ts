import { type Database, schema, type Transaction } from "@ticketya/erp-db";
import { toLimaDateString } from "@ticketya/shared";
import { and, desc, eq, isNull, lte } from "drizzle-orm";
import { conflicts, fail } from "../lib/errors";
import { lockRow } from "../lib/transaction";
import type { Write } from "../lib/write";
import type { CreateIgvRateRequest, IgvRateResponse, IgvRatesResponse } from "../schemas/igv-rates";

const { igvRate } = schema;

/** The general rate: 18% since March 2011, IPM included. */
const INITIAL_RATE = { validFrom: "2011-03-01", percentage: "18.00" };

const onConflict = conflicts({ igv_rate_valid_from_idx: "Ya hay una tasa de IGV desde esa fecha. Quítala primero." });

function toResponse({ id, validFrom, percentage }: typeof igvRate.$inferSelect): IgvRateResponse["rate"] {
  return { id, validFrom, percentage };
}

const mine = (tenantId: string) => and(eq(igvRate.tenantId, tenantId), isNull(igvRate.deletedAt));

/** Rate for a document issued on `day` (Lima, `YYYY-MM-DD`), in percent. Documents store a copy. */
export async function findIgvRate(db: Pick<Database, "select"> | Transaction, tenantId: string, day: string) {
  const [row] = await db
    .select()
    .from(igvRate)
    .where(and(mine(tenantId), lte(igvRate.validFrom, day)))
    .orderBy(desc(igvRate.validFrom))
    .limit(1);
  return row ? toResponse(row) : null;
}

export async function listIgvRates(db: Database, tenantId: string): Promise<IgvRatesResponse> {
  const [current, rows] = await Promise.all([
    findIgvRate(db, tenantId, toLimaDateString(new Date())),
    db.select().from(igvRate).where(mine(tenantId)).orderBy(desc(igvRate.validFrom)),
  ]);
  return { current, rates: rows.map(toResponse) };
}

async function addIgvRate({ tx, tenantId, audit }: Write, input: CreateIgvRateRequest) {
  const [row] = await tx
    .insert(igvRate)
    .values({ ...input, tenantId })
    .returning()
    .catch(onConflict);
  if (!row) throw new Error("The IGV rate was not inserted");
  await audit({ action: "igv_rate.created", entity: "igv_rate", entityId: row.id, after: row });
  return toResponse(row);
}

export const addInitialIgvRate = (w: Write) => addIgvRate(w, INITIAL_RATE);

/** Past days keep the rate they had. */
export async function createIgvRate(w: Write, input: CreateIgvRateRequest) {
  if (input.validFrom < toLimaDateString(new Date())) fail(400, "La tasa debe regir desde hoy o una fecha futura.");
  const [company] = await w.tx
    .select({ id: schema.company.id })
    .from(schema.company)
    .where(eq(schema.company.tenantId, w.tenantId));
  if (!company) fail(409, "Primero registra los datos de tu empresa.");
  return addIgvRate(w, input);
}

export async function deleteIgvRate({ tx, tenantId, userId, audit }: Write, id: string) {
  const before = await lockRow(tx, igvRate, tenantId, id, "Tasa de IGV no encontrada.");
  if (before.validFrom < toLimaDateString(new Date())) fail(409, "Esta tasa ya se usó en días anteriores.");
  const [after] = await tx
    .update(igvRate)
    .set({ deletedAt: new Date(), deletedBy: userId })
    .where(eq(igvRate.id, id))
    .returning();
  if (!after) throw new Error("The IGV rate was not deleted");
  await audit({ action: "igv_rate.deleted", entity: "igv_rate", entityId: id, before, after });
  return toResponse(after);
}
