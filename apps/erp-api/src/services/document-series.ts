import { type Database, schema, type Transaction } from "@ticketya/erp-db";
import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import { recordAudit } from "../lib/audit";
import { type BranchAccess, lockBranchRow } from "../lib/branch-access";
import { conflicts, fail } from "../lib/errors";
import type { Write } from "../lib/write";
import {
  type CreateSeriesRequest,
  type DocumentType,
  MAX_DOCUMENT_NUMBER,
  type SeriesResponse,
  type UpdateSeriesRequest,
} from "../schemas/document-series";
import type { BranchListQuery } from "../schemas/fields";
import { holdActiveBranch } from "./branches";

const { branch, company, documentSeries } = schema;
type Series = typeof documentSeries.$inferSelect;

const NOT_FOUND = "Serie no encontrada.";

const LABELS: Record<DocumentType, string> = {
  factura: "facturas",
  boleta: "boletas",
  factura_credit_note: "notas de crédito de facturas",
  boleta_credit_note: "notas de crédito de boletas",
  despatch_guide: "guías de remisión",
};

const onConflict = (type: DocumentType) =>
  conflicts({
    document_series_series_idx: "Tu empresa ya usa esa serie.",
    document_series_active_idx: `La sucursal ya tiene una serie activa de ${LABELS[type]}. Desactívala primero.`,
  });

function toResponse({ id, branchId, type, series, nextNumber, lastNumber, active }: Series): SeriesResponse["series"] {
  return { id, branchId, type, series, nextNumber, lastNumber, active };
}

export async function listSeries(db: Database, tenantId: string, branches: BranchAccess, query: BranchListQuery) {
  const onlyActive = query.includeInactive === "false";
  const rows = await db
    .select({ series: documentSeries })
    .from(documentSeries)
    .innerJoin(branch, and(eq(branch.tenantId, documentSeries.tenantId), eq(branch.id, documentSeries.branchId)))
    .where(
      and(
        eq(documentSeries.tenantId, tenantId),
        isNull(documentSeries.deletedAt),
        branches.where(documentSeries.branchId, query.branchId),
        onlyActive ? and(eq(documentSeries.active, true), eq(branch.active, true)) : undefined,
      ),
    )
    .orderBy(asc(branch.establishmentCode), asc(documentSeries.series));
  return rows.map((row) => toResponse(row.series));
}

/**
 * Takes the next number of the branch's active series. Save the document in the same transaction:
 * if it fails, the number is free again. Others wait for the series until this one ends, so take
 * the number last, after locking stock and balances. Issue with the `ruc` it returns: one read
 * earlier may have changed. `includeInactive` also takes it from a closed branch, for a sale made before.
 */
export async function takeNumber(
  hold: Pick<Write, "tx" | "tenantId" | "branches">,
  branchId: string,
  type: DocumentType,
  options: { includeInactive?: boolean } = {},
) {
  const { tx, tenantId } = hold;
  // Held so that neither the RUC changes nor the branch closes under a document being issued.
  const [issuer] = await tx.select().from(company).where(eq(company.tenantId, tenantId)).for("share");
  if (!issuer) fail(409, "Primero registra los datos de tu empresa.");
  const { name } = await holdActiveBranch(hold, branchId, options);
  const [row] = await tx
    .select()
    .from(documentSeries)
    .where(
      and(
        eq(documentSeries.tenantId, tenantId),
        eq(documentSeries.branchId, branchId),
        eq(documentSeries.type, type),
        eq(documentSeries.active, true),
        isNull(documentSeries.deletedAt),
      ),
    )
    .for("no key update");
  if (!row) fail(409, `La sucursal "${name}" no tiene una serie activa de ${LABELS[type]}.`);
  const number = row.nextNumber;
  if (number > MAX_DOCUMENT_NUMBER) fail(409, `La serie ${row.series} ya no tiene números. Crea otra.`);
  await tx
    .update(documentSeries)
    .set({ lastNumber: number, nextNumber: number + 1 })
    .where(eq(documentSeries.id, row.id));
  return { ruc: issuer.ruc, seriesId: row.id, series: row.series, number };
}

/** A number that was given before the backup that was restored, and that its document takes again. */
export type GivenNumber = { series: string; number: number; issuedAt: Date | null };

/**
 * `takeNumber` for one that has its number, from the branch where it was issued: the store may be linked to another by
 * now. Also a series that is inactive or was deleted. It has to be past the number: see "Raise the series" in docs/erp/backups.md.
 */
export async function takeAgain(
  { tx, tenantId }: Pick<Write, "tx" | "tenantId">,
  type: DocumentType,
  { series, number }: GivenNumber,
) {
  const [issuer] = await tx.select().from(company).where(eq(company.tenantId, tenantId)).for("share");
  if (!issuer) fail(409, "Primero registra los datos de tu empresa.");
  const [row] = await tx
    .select()
    .from(documentSeries)
    .where(and(eq(documentSeries.tenantId, tenantId), eq(documentSeries.series, series), eq(documentSeries.type, type)))
    .for("no key update");
  const name = `${series}-${number}`;
  if (!row) fail(409, `Esta venta ya tenía el comprobante ${name}, y falta crear la serie ${series} en su sucursal.`);
  if (number >= row.nextNumber) fail(409, `La serie ${series} todavía no pasa del número ${number}, que ya se usó.`);
  // One created again by hand: it has been used, so nobody can move it back.
  if (row.lastNumber === null) {
    const after = { lastNumber: row.nextNumber - 1 };
    await tx.update(documentSeries).set(after).where(eq(documentSeries.id, row.id));
    const entry = { action: "document_series.updated", entity: "document_series", entityId: row.id, before: row };
    await recordAudit(tx, { tenantId, userId: null }, { ...entry, after: { ...row, ...after } });
  }
  return { ruc: issuer.ruc, seriesId: row.id, series, number };
}

/** The branch of a series, also of a deleted one. */
export async function branchOfSeries({ tx, tenantId }: Pick<Write, "tx" | "tenantId">, series: string) {
  const [row] = await tx
    .select({ branchId: documentSeries.branchId })
    .from(documentSeries)
    .where(and(eq(documentSeries.tenantId, tenantId), eq(documentSeries.series, series)));
  return row?.branchId;
}

/** Whether the company has given a number to any document. */
export async function hasIssued(tx: Transaction, tenantId: string): Promise<boolean> {
  const used = and(eq(documentSeries.tenantId, tenantId), isNotNull(documentSeries.lastNumber));
  return (await tx.$count(documentSeries, used)) > 0;
}

/** One series of each type for a new branch: F001, B001, FC01, BC01 and T001, or the next free ones. */
export async function addDefaultSeries({ tx, tenantId, audit }: Write, branchId: string) {
  const rows = await tx
    .select({ series: documentSeries.series })
    .from(documentSeries)
    .where(eq(documentSeries.tenantId, tenantId));
  const used = new Set(rows.map((row) => row.series));
  for (let n = 1; n <= 99; n++) {
    const two = String(n).padStart(2, "0");
    const codes: Record<DocumentType, string> = {
      factura: `F0${two}`,
      boleta: `B0${two}`,
      factura_credit_note: `FC${two}`,
      boleta_credit_note: `BC${two}`,
      despatch_guide: `T0${two}`,
    };
    if (Object.values(codes).some((code) => used.has(code))) continue;
    for (const [type, series] of Object.entries(codes) as [DocumentType, string][]) {
      const [row] = await tx
        .insert(documentSeries)
        .values({ tenantId, branchId, type, series })
        .returning()
        .catch(onConflict(type));
      if (!row) throw new Error("The series was not inserted");
      await audit({ action: "document_series.created", entity: "document_series", entityId: row.id, after: row });
    }
    return;
  }
  // None left: the user creates them by hand.
}

export async function createSeries(w: Write, input: CreateSeriesRequest) {
  const { tx, tenantId, audit } = w;
  await holdActiveBranch(w, input.branchId);
  // A deleted series never gave a number, so it can come back, in any branch. Otherwise deleting
  // F001 by mistake would lose it forever.
  const [deleted] = await tx
    .select()
    .from(documentSeries)
    .where(
      and(
        eq(documentSeries.tenantId, tenantId),
        eq(documentSeries.series, input.series),
        isNotNull(documentSeries.deletedAt),
      ),
    )
    .for("no key update");
  const [row] = await (deleted
    ? tx
        .update(documentSeries)
        .set({ ...input, active: true, deletedAt: null, deletedBy: null })
        .where(eq(documentSeries.id, deleted.id))
        .returning()
    : tx
        .insert(documentSeries)
        .values({ ...input, tenantId })
        .returning()
  ).catch(onConflict(input.type));
  if (!row) throw new Error("The series was not saved");
  const action = deleted ? "document_series.restored" : "document_series.created";
  await audit({ action, entity: "document_series", entityId: row.id, before: deleted, after: row });
  return toResponse(row);
}

export async function updateSeries(w: Write, id: string, input: UpdateSeriesRequest) {
  const { tx, audit } = w;
  const before = await lockBranchRow(w, documentSeries, id, NOT_FOUND);
  if (before.lastNumber !== null && input.nextNumber !== undefined && input.nextNumber < before.nextNumber) {
    fail(409, `La serie ${before.series} ya tiene comprobantes: su número no puede bajar de ${before.nextNumber}.`);
  }
  const [after] = await tx
    .update(documentSeries)
    .set(input)
    .where(eq(documentSeries.id, id))
    .returning()
    .catch(onConflict(before.type));
  if (!after) throw new Error("The series was not updated");
  await audit({ action: "document_series.updated", entity: "document_series", entityId: id, before, after });
  return toResponse(after);
}

export async function deleteSeries(w: Write, id: string) {
  const { tx, userId, audit } = w;
  const before = await lockBranchRow(w, documentSeries, id, NOT_FOUND);
  if (before.lastNumber !== null) {
    fail(409, `La serie ${before.series} ya tiene comprobantes: desactívala en vez de eliminarla.`);
  }
  const [after] = await tx
    .update(documentSeries)
    .set({ deletedAt: new Date(), deletedBy: userId })
    .where(eq(documentSeries.id, id))
    .returning();
  if (!after) throw new Error("The series was not deleted");
  await audit({ action: "document_series.deleted", entity: "document_series", entityId: id, before, after });
  return toResponse(after);
}
