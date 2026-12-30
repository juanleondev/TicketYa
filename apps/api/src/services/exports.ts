import { type Database, schema } from "@ticketya/db";
import {
  CASH_MOVEMENT_DIRECTION_LABELS,
  CASH_MOVEMENT_REASON_LABELS,
  type CreateExportInput,
  type ExportBatch,
  type ExportFilters,
  exportFileName,
  exportFiltersSchema,
  formatSaleNoteNumber,
  fromCents,
  newId,
  toLimaExcelSerial,
} from "@ticketya/shared";
import { buildXlsx, XLSX_CONTENT_TYPE, type XlsxCell, type XlsxSheet } from "@ticketya/shared/xlsx";
import { and, asc, count, desc, eq, inArray, isNull, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { HTTPException } from "hono/http-exception";
import { chunk } from "../lib/chunk";
import { fail } from "../lib/errors";
import type { Bindings } from "../types";
import { cashMovementFilters } from "./cash-movements";
import { saleNoteFilters } from "./sale-notes";
import { storeLabel } from "./stores";

const { cashMovement, exportBatch, product, register, saleNote, saleNoteItem, saleNotePayment, store, user } = schema;

const reconciledProduct = alias(product, "reconciled_product");

export const exportFileKey = (tenantId: string, batchId: string) => `tenants/${tenantId}/exports/${batchId}.xlsx`;

const DOC_TYPE_LABELS: Record<string, string> = { dni: "DNI", ruc: "RUC", ce: "CE", passport: "Pasaporte" };
const STATUS_LABELS: Record<string, string> = { issued: "Emitida", voided: "Anulada" };
const MOVEMENT_STATUS_LABELS: Record<string, string> = { active: "Activo", voided: "Anulado" };

const money = (cents: number): XlsxCell => ({ type: "money", value: fromCents(cents) });
const date = (value: Date): XlsxCell => ({ type: "date", value: toLimaExcelSerial(value) });

type ExportBatchRow = typeof exportBatch.$inferSelect;

function toExportBatch(row: ExportBatchRow, requestedByName: string | null): ExportBatch {
  const parsed = exportFiltersSchema.safeParse(row.filters);
  const filters: ExportFilters = parsed.success
    ? parsed.data
    : { from: "", to: "", storeId: null, sellerId: null, status: null, onlyNotExported: true };
  return {
    id: row.id,
    status: row.status,
    filters,
    noteCount: row.noteCount,
    fileName: exportFileName(filters),
    requestedByName,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
  };
}

/** Sets `exported_at`/`export_batch_id` of the notes; with `onlyUnclaimed`, skips notes already exported. */
function markExported(
  db: Database,
  tenantId: string,
  batchId: string,
  noteIds: string[],
  now: Date,
  onlyUnclaimed: boolean,
) {
  return chunk(noteIds, 90).map((ids) =>
    db
      .update(saleNote)
      .set({ exportedAt: now, exportBatchId: batchId })
      .where(
        and(
          eq(saleNote.tenantId, tenantId),
          inArray(saleNote.id, ids),
          onlyUnclaimed ? isNull(saleNote.exportedAt) : undefined,
        ),
      ),
  );
}

/**
 * Generates the .xlsx of the notes matching the filters (sheets "Notas",
 * "Ítems", "Pagos", and "Resumen" for businesses with several stores), stores it in R2, records the `export_batch` and marks the
 * notes as exported. The "Movimientos" sheet adds the cash movements of the
 * same Lima days, store and seller; they are not marked, so every export of a range
 * lists all of its movements. 422 only when neither a note nor a movement matches.
 *
 * With `onlyNotExported` the notes are claimed (marked with this batch where
 * still unexported) before the file is built, and the file holds only the
 * claimed notes, so two concurrent exports never hand the same note to
 * accounting twice. A failed upload releases the claim.
 */
export async function createExport(
  env: Pick<Bindings, "FILES">,
  db: Database,
  tenantId: string,
  userId: string,
  input: CreateExportInput,
): Promise<ExportBatch> {
  const filters: ExportFilters = {
    from: input.from,
    to: input.to,
    storeId: input.storeId ?? null,
    sellerId: input.sellerId ?? null,
    status: input.status ?? null,
    onlyNotExported: input.onlyNotExported,
  };
  const id = newId();
  const fileKey = exportFileKey(tenantId, id);
  const claim = filters.onlyNotExported;
  const filterWhere = saleNoteFilters(tenantId, { ...filters, exported: claim ? "no" : undefined });
  const movementWhere = cashMovementFilters(tenantId, {
    from: filters.from,
    to: filters.to,
    storeId: filters.storeId,
    userId: filters.sellerId,
  });
  const [stores] = await db.select({ value: count() }).from(store).where(eq(store.tenantId, tenantId));
  const withSummary = (stores?.value ?? 0) > 1;

  if (claim) {
    // No candidates still builds a file when the range has cash movements; `buildAndStore` decides.
    const candidates = await db.select({ id: saleNote.id }).from(saleNote).where(filterWhere);
    const now = new Date();
    await db.batch([
      db
        .insert(exportBatch)
        .values({ id, tenantId, requestedBy: userId, filters, status: "pending", fileKey, createdAt: now }),
      ...markExported(
        db,
        tenantId,
        id,
        candidates.map((note) => note.id),
        now,
        true,
      ),
    ]);
  }

  // Claimed notes are read back by batch id: a concurrent export may have taken some of the candidates.
  const where = claim ? (and(eq(saleNote.tenantId, tenantId), eq(saleNote.exportBatchId, id)) as SQL) : filterWhere;
  try {
    const noteIds = await buildAndStore(env, db, where, movementWhere, fileKey, withSummary);
    const now = new Date();
    if (claim) {
      await db
        .update(exportBatch)
        .set({ status: "ready", noteCount: noteIds.length, completedAt: now })
        .where(and(eq(exportBatch.tenantId, tenantId), eq(exportBatch.id, id)));
    } else {
      await db.batch([
        db.insert(exportBatch).values({
          id,
          tenantId,
          requestedBy: userId,
          filters,
          status: "ready",
          fileKey,
          noteCount: noteIds.length,
          createdAt: now,
          completedAt: now,
        }),
        ...markExported(db, tenantId, id, noteIds, now, false),
      ]);
    }
  } catch (error) {
    if (claim) await releaseClaim(db, tenantId, id, error instanceof HTTPException);
    throw error;
  }

  return getExport(db, tenantId, id);
}

const NOTHING_TO_EXPORT = "No hay notas de venta ni movimientos de caja para exportar con esos filtros.";

/** Gives the claimed notes back; the batch row is removed when nothing was claimed (`discard`), else marked failed. */
async function releaseClaim(db: Database, tenantId: string, batchId: string, discard: boolean): Promise<void> {
  await db.batch([
    db
      .update(saleNote)
      .set({ exportedAt: null, exportBatchId: null })
      .where(and(eq(saleNote.tenantId, tenantId), eq(saleNote.exportBatchId, batchId))),
    discard
      ? db.delete(exportBatch).where(and(eq(exportBatch.tenantId, tenantId), eq(exportBatch.id, batchId)))
      : db
          .update(exportBatch)
          .set({ status: "failed", completedAt: new Date() })
          .where(and(eq(exportBatch.tenantId, tenantId), eq(exportBatch.id, batchId))),
  ]);
}

/**
 * Builds the workbook of the notes matching `where` and the cash movements
 * matching `movementWhere`, uploads it and returns the note IDs (422 when
 * neither a note nor a movement matches). `withSummary` adds the "Resumen"
 * sheet with the totals per store and of all of them.
 */
async function buildAndStore(
  env: Pick<Bindings, "FILES">,
  db: Database,
  where: SQL,
  movementWhere: SQL,
  fileKey: string,
  withSummary: boolean,
): Promise<string[]> {
  const order = [asc(saleNote.issuedAt), asc(saleNote.series), asc(saleNote.number)];

  const notes = await db
    .select({
      id: saleNote.id,
      series: saleNote.series,
      number: saleNote.number,
      issuedAt: saleNote.issuedAt,
      storeId: saleNote.storeId,
      storeName: storeLabel,
      registerName: register.name,
      sellerName: user.name,
      customerDocType: saleNote.customerDocType,
      customerDocNumber: saleNote.customerDocNumber,
      customerName: saleNote.customerName,
      subtotal: saleNote.subtotal,
      itemsDiscount: saleNote.itemsDiscount,
      discount: saleNote.discount,
      total: saleNote.total,
      tendered: saleNote.tendered,
      status: saleNote.status,
      voidReason: saleNote.voidReason,
      note: saleNote.note,
    })
    .from(saleNote)
    .innerJoin(store, eq(store.id, saleNote.storeId))
    .innerJoin(register, eq(register.id, saleNote.registerId))
    .innerJoin(user, eq(user.id, saleNote.sellerId))
    .where(where)
    .orderBy(...order);

  const [items, payments, movements] = await Promise.all([
    db
      .select({
        saleNoteId: saleNoteItem.saleNoteId,
        series: saleNote.series,
        number: saleNote.number,
        issuedAt: saleNote.issuedAt,
        storeName: storeLabel,
        position: saleNoteItem.position,
        description: saleNoteItem.description,
        sku: product.sku,
        quantity: saleNoteItem.quantity,
        unitPrice: saleNoteItem.unitPrice,
        discount: saleNoteItem.discount,
        total: saleNoteItem.total,
        isUnlisted: saleNoteItem.isUnlisted,
        reconciledProductName: reconciledProduct.name,
      })
      .from(saleNoteItem)
      .innerJoin(saleNote, eq(saleNote.id, saleNoteItem.saleNoteId))
      .innerJoin(store, eq(store.id, saleNote.storeId))
      .leftJoin(product, eq(product.id, saleNoteItem.productId))
      .leftJoin(reconciledProduct, eq(reconciledProduct.id, saleNoteItem.reconciledProductId))
      .where(where)
      .orderBy(...order, asc(saleNoteItem.position)),
    db
      .select({
        saleNoteId: saleNotePayment.saleNoteId,
        series: saleNote.series,
        number: saleNote.number,
        issuedAt: saleNote.issuedAt,
        storeName: storeLabel,
        method: saleNotePayment.paymentMethodName,
        amount: saleNotePayment.amount,
        reference: saleNotePayment.reference,
      })
      .from(saleNotePayment)
      .innerJoin(saleNote, eq(saleNote.id, saleNotePayment.saleNoteId))
      .innerJoin(store, eq(store.id, saleNote.storeId))
      .where(where)
      .orderBy(...order),
    db
      .select({
        occurredAt: cashMovement.occurredAt,
        storeId: cashMovement.storeId,
        storeName: storeLabel,
        registerName: register.name,
        userName: user.name,
        direction: cashMovement.direction,
        reason: cashMovement.reason,
        counterparty: cashMovement.counterparty,
        amount: cashMovement.amount,
        status: cashMovement.status,
        note: cashMovement.note,
      })
      .from(cashMovement)
      .innerJoin(store, eq(store.id, cashMovement.storeId))
      .innerJoin(register, eq(register.id, cashMovement.registerId))
      .innerJoin(user, eq(user.id, cashMovement.userId))
      .where(movementWhere)
      .orderBy(asc(cashMovement.occurredAt), asc(cashMovement.id)),
  ]);
  if (notes.length === 0 && movements.length === 0) fail(422, NOTHING_TO_EXPORT);
  // Notes synced between the queries are left for the next export.
  const noteIds = new Set(notes.map((note) => note.id));

  const file = buildXlsx([
    {
      name: "Notas",
      columns: [
        { header: "Nota", width: 16 },
        { header: "Serie", width: 8 },
        { header: "Número", width: 10 },
        { header: "Fecha", width: 17 },
        { header: "Tienda", width: 18 },
        { header: "Caja", width: 12 },
        { header: "Vendedor", width: 20 },
        { header: "Tipo doc.", width: 10 },
        { header: "N° doc.", width: 14 },
        { header: "Cliente", width: 24 },
        { header: "Subtotal", width: 12 },
        { header: "Desc. ítems", width: 12 },
        { header: "Desc. nota", width: 12 },
        { header: "Total", width: 12 },
        { header: "Efectivo recibido", width: 12 },
        { header: "Estado", width: 10 },
        { header: "Motivo de anulación", width: 24 },
        { header: "Observación", width: 24 },
      ],
      rows: notes.map((note) => [
        formatSaleNoteNumber(note.series, note.number),
        note.series,
        note.number,
        date(note.issuedAt),
        note.storeName,
        note.registerName,
        note.sellerName,
        note.customerDocType ? (DOC_TYPE_LABELS[note.customerDocType] ?? note.customerDocType) : null,
        note.customerDocNumber,
        note.customerName,
        money(note.subtotal),
        money(note.itemsDiscount),
        money(note.discount),
        money(note.total),
        note.tendered === null ? null : money(note.tendered),
        STATUS_LABELS[note.status] ?? note.status,
        note.voidReason,
        note.note,
      ]),
    },
    {
      name: "Ítems",
      columns: [
        { header: "Nota", width: 16 },
        { header: "Fecha", width: 17 },
        { header: "N°", width: 5 },
        { header: "Descripción", width: 36 },
        { header: "SKU", width: 12 },
        { header: "Cantidad", width: 10 },
        { header: "Precio unitario", width: 14 },
        { header: "Descuento", width: 12 },
        { header: "Total", width: 12 },
        { header: "No listado", width: 10 },
        { header: "Producto conciliado", width: 30 },
        // Last on this and the next sheets, so the columns people already use do not move.
        { header: "Tienda", width: 18 },
      ],
      rows: items
        .filter((item) => noteIds.has(item.saleNoteId))
        .map((item) => [
          formatSaleNoteNumber(item.series, item.number),
          date(item.issuedAt),
          item.position + 1,
          item.description,
          item.sku,
          item.quantity,
          money(item.unitPrice),
          money(item.discount),
          money(item.total),
          item.isUnlisted ? "Sí" : "No",
          item.reconciledProductName,
          item.storeName,
        ]),
    },
    {
      name: "Pagos",
      columns: [
        { header: "Nota", width: 16 },
        { header: "Fecha", width: 17 },
        { header: "Método de pago", width: 18 },
        { header: "Monto", width: 12 },
        { header: "Referencia", width: 18 },
        { header: "Tienda", width: 18 },
      ],
      rows: payments
        .filter((payment) => noteIds.has(payment.saleNoteId))
        .map((payment) => [
          formatSaleNoteNumber(payment.series, payment.number),
          date(payment.issuedAt),
          payment.method,
          money(payment.amount),
          payment.reference,
          payment.storeName,
        ]),
    },
    {
      name: "Movimientos",
      columns: [
        { header: "Fecha", width: 17 },
        { header: "Caja", width: 12 },
        { header: "Vendedor", width: 20 },
        { header: "Tipo", width: 10 },
        { header: "Motivo", width: 22 },
        { header: "Persona", width: 20 },
        { header: "Monto", width: 12 },
        { header: "Estado", width: 10 },
        { header: "Nota", width: 30 },
        { header: "Tienda", width: 18 },
      ],
      rows: movements.map((movement) => [
        date(movement.occurredAt),
        movement.registerName,
        movement.userName,
        CASH_MOVEMENT_DIRECTION_LABELS[movement.direction],
        CASH_MOVEMENT_REASON_LABELS[movement.reason],
        movement.counterparty,
        money(movement.amount),
        MOVEMENT_STATUS_LABELS[movement.status] ?? movement.status,
        movement.note,
        movement.storeName,
      ]),
    },
    ...(withSummary ? [summarySheet(notes, movements)] : []),
  ]);

  await env.FILES.put(fileKey, file, { httpMetadata: { contentType: XLSX_CONTENT_TYPE } });
  return [...noteIds];
}

interface StoreSummary {
  name: string;
  issuedCount: number;
  issuedTotal: number;
  voidedCount: number;
  cashIn: number;
  cashOut: number;
}

/** Totals of the file per store, by name, and of all of them in the last row. Voided notes and movements add no money. */
function summarySheet(
  notes: { storeId: string; storeName: string; status: string; total: number }[],
  movements: { storeId: string; storeName: string; status: string; direction: string; amount: number }[],
): XlsxSheet {
  const empty = (name: string): StoreSummary => ({
    name,
    issuedCount: 0,
    issuedTotal: 0,
    voidedCount: 0,
    cashIn: 0,
    cashOut: 0,
  });
  const all = empty("Todas las tiendas");
  const byStore = new Map<string, StoreSummary>();
  const summariesOf = (row: { storeId: string; storeName: string }) => {
    const summary = byStore.get(row.storeId) ?? empty(row.storeName);
    byStore.set(row.storeId, summary);
    return [summary, all];
  };
  for (const note of notes) {
    for (const summary of summariesOf(note)) {
      if (note.status === "voided") summary.voidedCount += 1;
      else {
        summary.issuedCount += 1;
        summary.issuedTotal += note.total;
      }
    }
  }
  for (const movement of movements) {
    for (const summary of summariesOf(movement)) {
      if (movement.status === "voided") continue;
      if (movement.direction === "in") summary.cashIn += movement.amount;
      else summary.cashOut += movement.amount;
    }
  }
  const stores = [...byStore.values()].sort((a, b) => a.name.localeCompare(b.name, "es"));
  return {
    name: "Resumen",
    columns: [
      { header: "Tienda", width: 24 },
      // Only what is in the file, which the filters may have cut down: not all that the store sold or paid.
      { header: "Notas emitidas en el archivo", width: 27 },
      { header: "Total de esas notas", width: 19 },
      { header: "Notas anuladas en el archivo", width: 27 },
      { header: "Ingresos de caja en el archivo", width: 28 },
      { header: "Salidas de caja en el archivo", width: 28 },
    ],
    // With one store in the file its row already is the total.
    rows: (stores.length > 1 ? [...stores, all] : stores).map((summary) => [
      summary.name,
      summary.issuedCount,
      money(summary.issuedTotal),
      summary.voidedCount,
      money(summary.cashIn),
      money(summary.cashOut),
    ]),
  };
}

function selectExports(db: Database) {
  return db
    .select({ batch: exportBatch, requestedByName: user.name })
    .from(exportBatch)
    .leftJoin(user, eq(user.id, exportBatch.requestedBy));
}

export async function getExport(db: Database, tenantId: string, id: string): Promise<ExportBatch> {
  const [row] = await selectExports(db).where(and(eq(exportBatch.tenantId, tenantId), eq(exportBatch.id, id)));
  if (!row) fail(404, "Exportación no encontrada.");
  return toExportBatch(row.batch, row.requestedByName);
}

export async function listExports(db: Database, tenantId: string): Promise<ExportBatch[]> {
  const rows = await selectExports(db)
    .where(eq(exportBatch.tenantId, tenantId))
    .orderBy(desc(exportBatch.createdAt))
    .limit(50);
  return rows.map((row) => toExportBatch(row.batch, row.requestedByName));
}

/** The stored .xlsx and its download name; 404 when missing. */
export async function getExportFile(
  env: Pick<Bindings, "FILES">,
  db: Database,
  tenantId: string,
  id: string,
): Promise<{ body: ReadableStream; fileName: string }> {
  const row = await db.query.exportBatch.findFirst({
    where: and(eq(exportBatch.tenantId, tenantId), eq(exportBatch.id, id)),
  });
  if (!row?.fileKey) fail(404, "Exportación no encontrada.");
  const object = await env.FILES.get(row.fileKey);
  if (!object) fail(404, "El archivo de la exportación ya no está disponible.");
  return { body: object.body, fileName: toExportBatch(row, null).fileName };
}
