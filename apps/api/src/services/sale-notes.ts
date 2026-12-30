import { type Database, schema } from "@ticketya/db";
import {
  computeSaleNoteTotals,
  limaDayRange,
  lineTotal,
  newId,
  type SaleDocument,
  type SaleNoteDetail,
  type SaleNoteInput,
  type SaleNoteSummary,
  type SaleNotesQuery,
  type SaleNotesResponse,
  type SyncPushResponse,
} from "@ticketya/shared";
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lt, type SQL, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { alias } from "drizzle-orm/sqlite-core";
import { chunk } from "../lib/chunk";
import { fail, isUniqueViolation } from "../lib/errors";
import { heldResolutions, holdSaleNote } from "./held-sale-notes";
import { documentStatuses, hasDocument, toSaleDocument } from "./sale-documents";
import { storeLabel } from "./stores";

const {
  auditLog,
  domainEvent,
  member,
  paymentMethod,
  paymentVoucher,
  product,
  register,
  saleNote,
  saleNoteItem,
  saleNotePayment,
  store,
  user,
} = schema;

/** Rejection reasons shown to sellers in the POS history (Spanish). */
export const REJECTION = {
  wrongRegister: "La nota no pertenece a esta caja.",
  unknownRegister: "Caja, tienda o serie desconocida.",
  unknownSeller: "El vendedor no pertenece a este negocio.",
  unknownProduct: "La nota incluye productos que no pertenecen al catálogo de este negocio.",
  unknownPaymentMethod: "Método de pago desconocido.",
  duplicateId: "El identificador de la nota ya existe.",
} as const;

/** Stores a checked note with its `sale_note.issued` event, and `also` in the same transaction. */
export async function insertSaleNote(
  db: Database,
  tenantId: string,
  note: SaleNoteInput,
  methodNameById: ReadonlyMap<string, string>,
  also: BatchItem<"sqlite">[] = [],
): Promise<void> {
  const totals = computeSaleNoteTotals(note.items, note.discount);
  await db.batch([
    db.insert(saleNote).values({
      id: note.id,
      tenantId,
      storeId: note.storeId,
      registerId: note.registerId,
      series: note.series,
      number: note.number,
      sellerId: note.sellerId,
      customerDocType: note.customer?.docType ?? null,
      customerDocNumber: note.customer?.docNumber ?? null,
      customerName: note.customer?.name ?? null,
      requestedDocument: note.requestedDocument ?? null,
      subtotal: totals.subtotal,
      itemsDiscount: totals.itemsDiscount,
      discount: totals.noteDiscount,
      total: totals.total,
      tendered: note.tendered ?? null,
      note: note.note ?? null,
      issuedAt: new Date(note.issuedAt),
    }),
    ...note.items.map((item, position) =>
      db.insert(saleNoteItem).values({
        id: item.id,
        tenantId,
        saleNoteId: note.id,
        position,
        productId: item.productId,
        description: item.description,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        discount: item.discount,
        total: lineTotal(item),
        isUnlisted: item.productId === null,
      }),
    ),
    ...note.payments.map((payment) =>
      db.insert(saleNotePayment).values({
        id: payment.id,
        tenantId,
        saleNoteId: note.id,
        paymentMethodId: payment.paymentMethodId,
        paymentMethodName: methodNameById.get(payment.paymentMethodId) ?? "",
        amount: payment.amount,
        reference: payment.reference ?? null,
        voucherId: payment.voucherId ?? null,
      }),
    ),
    db
      .update(register)
      .set({ lastNumber: sql`max(${register.lastNumber}, ${note.number})` })
      // A held sale is recorded with a number of another series, which says nothing of this counter.
      .where(and(eq(register.tenantId, tenantId), eq(register.id, note.registerId), eq(register.series, note.series))),
    db.insert(domainEvent).values({
      id: newId(),
      tenantId,
      type: "sale_note.issued",
      aggregateId: note.id,
      payload: { id: note.id, series: note.series, number: note.number, total: totals.total },
    }),
    ...also,
  ]);
}

/**
 * Stores sale notes pushed from registers. Idempotent: notes that already
 * exist are reported as accepted so devices can safely retry. With `device`,
 * notes of another register or store are rejected. One whose number another note already has is
 * held for a person to decide (see `held-sale-notes.ts`).
 */
export async function pushSaleNotes(
  db: Database,
  tenantId: string,
  notes: SaleNoteInput[],
  device?: { registerId: string; storeId: string },
): Promise<SyncPushResponse> {
  const held: NonNullable<SyncPushResponse["held"]> = [];
  const result: SyncPushResponse = { accepted: [], rejected: [] };
  if (notes.length === 0) return result;

  const registerIds = [...new Set(notes.map((n) => n.registerId))];
  const sellerIds = [...new Set(notes.map((n) => n.sellerId))];
  const [existing, resolutions, registers, methods, sellers] = await Promise.all([
    db
      .select({ id: saleNote.id })
      .from(saleNote)
      .where(
        and(
          eq(saleNote.tenantId, tenantId),
          inArray(
            saleNote.id,
            notes.map((n) => n.id),
          ),
        ),
      ),
    heldResolutions(
      db,
      tenantId,
      notes.map((n) => n.id),
    ),
    db
      .select({ id: register.id, storeId: register.storeId, series: register.series })
      .from(register)
      .where(and(eq(register.tenantId, tenantId), inArray(register.id, registerIds))),
    db
      .select({ id: paymentMethod.id, name: paymentMethod.name })
      .from(paymentMethod)
      .where(eq(paymentMethod.tenantId, tenantId)),
    db
      .select({ userId: member.userId })
      .from(member)
      .where(and(eq(member.organizationId, tenantId), inArray(member.userId, sellerIds))),
  ]);

  const productIds = [...new Set(notes.flatMap((n) => n.items.flatMap((i) => (i.productId ? [i.productId] : []))))];
  const knownProducts = new Set<string>();
  for (const ids of chunk(productIds, 90)) {
    const rows = await db
      .select({ id: product.id })
      .from(product)
      .where(and(eq(product.tenantId, tenantId), inArray(product.id, ids)));
    for (const row of rows) knownProducts.add(row.id);
  }

  const existingIds = new Set(existing.map((row) => row.id));
  const registerById = new Map(registers.map((row) => [row.id, row]));
  const methodNameById = new Map(methods.map((row) => [row.id, row.name]));
  const memberIds = new Set(sellers.map((row) => row.userId));

  for (const note of notes) {
    if (existingIds.has(note.id)) {
      result.accepted.push(note.id);
      continue;
    }

    const reject = (reason: string) => result.rejected.push({ id: note.id, reason });
    const resolution = resolutions.get(note.id);
    if (resolution !== undefined) {
      held.push({ id: note.id, discarded: resolution === "discarded" });
      continue;
    }
    if (device && (note.registerId !== device.registerId || note.storeId !== device.storeId)) {
      reject(REJECTION.wrongRegister);
      continue;
    }
    const reg = registerById.get(note.registerId);
    if (!reg || reg.storeId !== note.storeId || reg.series !== note.series) {
      reject(REJECTION.unknownRegister);
      continue;
    }
    if (!memberIds.has(note.sellerId)) {
      reject(REJECTION.unknownSeller);
      continue;
    }
    if (note.items.some((item) => item.productId !== null && !knownProducts.has(item.productId))) {
      reject(REJECTION.unknownProduct);
      continue;
    }
    if (note.payments.some((p) => !methodNameById.has(p.paymentMethodId))) {
      reject(REJECTION.unknownPaymentMethod);
      continue;
    }

    try {
      await insertSaleNote(db, tenantId, note, methodNameById);
      result.accepted.push(note.id);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // The same note stored concurrently (a retry, or two tabs of one device pushing at once)
      // can violate the series/number index before the id one: it is accepted either way.
      const stored = await db.query.saleNote.findFirst({
        where: and(eq(saleNote.tenantId, tenantId), eq(saleNote.id, note.id)),
        columns: { id: true },
      });
      if (stored) result.accepted.push(note.id);
      else if (isUniqueViolation(error, "sale_note.series") && (await holdSaleNote(db, tenantId, note))) {
        held.push({ id: note.id, discarded: false });
      } else reject(REJECTION.duplicateId);
    }
  }

  if (held.length > 0) result.held = held;
  return result;
}

// ---------------------------------------------------------------------------
// Admin queries

const voider = alias(user, "voider");

function summaryColumns() {
  return {
    id: saleNote.id,
    series: saleNote.series,
    number: saleNote.number,
    storeId: saleNote.storeId,
    storeName: storeLabel,
    registerId: saleNote.registerId,
    registerName: register.name,
    sellerId: saleNote.sellerId,
    sellerName: user.name,
    customerDocType: saleNote.customerDocType,
    customerDocNumber: saleNote.customerDocNumber,
    customerName: saleNote.customerName,
    requestedDocument: saleNote.requestedDocument,
    subtotal: saleNote.subtotal,
    itemsDiscount: saleNote.itemsDiscount,
    discount: saleNote.discount,
    total: saleNote.total,
    status: saleNote.status,
    itemCount: sql<number>`(select count(*) from sale_note_item i where i.sale_note_id = ${saleNote.id})`,
    hasPendingUnlisted: sql<number>`exists(select 1 from sale_note_item i where i.sale_note_id = ${saleNote.id} and i.is_unlisted = 1 and i.reconciled_at is null)`,
    issuedAt: saleNote.issuedAt,
    receivedAt: saleNote.receivedAt,
    voidedAt: saleNote.voidedAt,
    exportedAt: saleNote.exportedAt,
  };
}

interface SummaryRow
  extends Omit<
    SaleNoteSummary,
    "document" | "customerDocType" | "hasPendingUnlisted" | "issuedAt" | "receivedAt" | "voidedAt" | "exportedAt"
  > {
  customerDocType: string | null;
  hasPendingUnlisted: number;
  issuedAt: Date;
  receivedAt: Date;
  voidedAt: Date | null;
  exportedAt: Date | null;
}

function toSummary(row: SummaryRow, document: SaleDocument | null): SaleNoteSummary {
  return {
    ...row,
    document,
    customerDocType: (row.customerDocType as SaleNoteSummary["customerDocType"]) ?? null,
    itemCount: Number(row.itemCount),
    hasPendingUnlisted: Boolean(row.hasPendingUnlisted),
    issuedAt: row.issuedAt.toISOString(),
    receivedAt: row.receivedAt.toISOString(),
    voidedAt: row.voidedAt?.toISOString() ?? null,
    exportedAt: row.exportedAt?.toISOString() ?? null,
  };
}

/** Filters shared by the admin list and the Excel export (issuedAt in Lima days). */
export function saleNoteFilters(
  tenantId: string,
  filters: {
    from?: string | null;
    to?: string | null;
    storeId?: string | null;
    sellerId?: string | null;
    registerId?: string | null;
    status?: "issued" | "voided" | null;
    exported?: "yes" | "no";
    document?: SaleNotesQuery["document"];
  },
): SQL {
  const conditions: SQL[] = [eq(saleNote.tenantId, tenantId)];
  if (filters.from || filters.to) {
    const { start, end } = limaDayRange(filters.from ?? "2000-01-01", filters.to ?? "2999-12-31");
    if (filters.from) conditions.push(gte(saleNote.issuedAt, start));
    if (filters.to) conditions.push(lt(saleNote.issuedAt, end));
  }
  if (filters.storeId) conditions.push(eq(saleNote.storeId, filters.storeId));
  if (filters.sellerId) conditions.push(eq(saleNote.sellerId, filters.sellerId));
  if (filters.registerId) conditions.push(eq(saleNote.registerId, filters.registerId));
  if (filters.status) conditions.push(eq(saleNote.status, filters.status));
  if (filters.exported === "yes") conditions.push(isNotNull(saleNote.exportedAt));
  if (filters.exported === "no") conditions.push(isNull(saleNote.exportedAt));
  if (filters.document) conditions.push(hasDocument(tenantId, filters.document));
  return and(...conditions) as SQL;
}

export async function listSaleNotes(db: Database, tenantId: string, query: SaleNotesQuery): Promise<SaleNotesResponse> {
  const where = saleNoteFilters(tenantId, query);
  const [rows, [total], storeTotals] = await Promise.all([
    db
      .select(summaryColumns())
      .from(saleNote)
      .innerJoin(store, eq(store.id, saleNote.storeId))
      .innerJoin(register, eq(register.id, saleNote.registerId))
      .innerJoin(user, eq(user.id, saleNote.sellerId))
      .where(where)
      .orderBy(desc(saleNote.issuedAt), desc(saleNote.number))
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize),
    db.select({ value: count() }).from(saleNote).where(where),
    db
      .select({
        storeId: store.id,
        storeName: storeLabel,
        issuedCount: sql<number>`sum(${saleNote.status} = 'issued')`,
        issuedTotal: sql<number>`sum(case when ${saleNote.status} = 'issued' then ${saleNote.total} else 0 end)`,
      })
      .from(saleNote)
      .innerJoin(store, eq(store.id, saleNote.storeId))
      .where(where)
      .groupBy(store.id)
      .orderBy(asc(storeLabel), asc(store.id)),
  ]);
  const documents = await documentStatuses(
    db,
    tenantId,
    rows.map(({ id }) => id),
  );
  return {
    page: query.page,
    pageSize: query.pageSize,
    total: total?.value ?? 0,
    saleNotes: rows.map((row) => toSummary(row, toSaleDocument(documents.get(row.id)))),
    storeTotals,
  };
}

export async function getSaleNoteDetail(db: Database, tenantId: string, id: string): Promise<SaleNoteDetail> {
  const [row] = await db
    .select({
      ...summaryColumns(),
      tendered: saleNote.tendered,
      note: saleNote.note,
      voidReason: saleNote.voidReason,
      voidedByName: voider.name,
      exportBatchId: saleNote.exportBatchId,
    })
    .from(saleNote)
    .innerJoin(store, eq(store.id, saleNote.storeId))
    .innerJoin(register, eq(register.id, saleNote.registerId))
    .innerJoin(user, eq(user.id, saleNote.sellerId))
    .leftJoin(voider, eq(voider.id, saleNote.voidedBy))
    .where(and(eq(saleNote.tenantId, tenantId), eq(saleNote.id, id)));
  if (!row) fail(404, "Nota de venta no encontrada.");

  const [documents, items, payments] = await Promise.all([
    documentStatuses(db, tenantId, [id]),
    db
      .select({
        id: saleNoteItem.id,
        position: saleNoteItem.position,
        productId: saleNoteItem.productId,
        description: saleNoteItem.description,
        quantity: saleNoteItem.quantity,
        unitPrice: saleNoteItem.unitPrice,
        discount: saleNoteItem.discount,
        total: saleNoteItem.total,
        isUnlisted: saleNoteItem.isUnlisted,
        reconciledProductId: saleNoteItem.reconciledProductId,
        reconciledProductName: product.name,
        reconciledAt: saleNoteItem.reconciledAt,
      })
      .from(saleNoteItem)
      .leftJoin(product, eq(product.id, saleNoteItem.reconciledProductId))
      .where(and(eq(saleNoteItem.tenantId, tenantId), eq(saleNoteItem.saleNoteId, id)))
      .orderBy(asc(saleNoteItem.position)),
    db
      .select({
        id: saleNotePayment.id,
        paymentMethodId: saleNotePayment.paymentMethodId,
        paymentMethodName: saleNotePayment.paymentMethodName,
        amount: saleNotePayment.amount,
        reference: saleNotePayment.reference,
        voucherId: saleNotePayment.voucherId,
        uploadedVoucherId: paymentVoucher.id,
      })
      .from(saleNotePayment)
      .leftJoin(
        paymentVoucher,
        and(eq(paymentVoucher.tenantId, tenantId), eq(paymentVoucher.id, saleNotePayment.voucherId)),
      )
      .where(and(eq(saleNotePayment.tenantId, tenantId), eq(saleNotePayment.saleNoteId, id))),
  ]);

  const { tendered, note, voidReason, voidedByName, exportBatchId, ...summary } = row;
  return {
    ...toSummary(summary, toSaleDocument(documents.get(id))),
    tendered,
    note,
    voidReason,
    voidedByName,
    exportBatchId,
    items: items.map((item) => ({ ...item, reconciledAt: item.reconciledAt?.toISOString() ?? null })),
    payments: payments.map(({ uploadedVoucherId, ...payment }) => ({
      ...payment,
      voucherUploaded: uploadedVoucherId !== null,
    })),
  };
}

export async function voidSaleNote(
  db: Database,
  tenantId: string,
  userId: string,
  id: string,
  reason: string,
): Promise<SaleNoteDetail> {
  const current = await db.query.saleNote.findFirst({
    where: and(eq(saleNote.tenantId, tenantId), eq(saleNote.id, id)),
    columns: { status: true, series: true, number: true },
  });
  if (!current) fail(404, "Nota de venta no encontrada.");
  if (current.status === "voided") fail(409, "La nota de venta ya está anulada.");

  const now = new Date();
  await db.batch([
    db
      .update(saleNote)
      .set({ status: "voided", voidedAt: now, voidedBy: userId, voidReason: reason })
      .where(and(eq(saleNote.tenantId, tenantId), eq(saleNote.id, id), eq(saleNote.status, "issued"))),
    db.insert(domainEvent).values({
      id: newId(),
      tenantId,
      type: "sale_note.voided",
      aggregateId: id,
      payload: { id, series: current.series, number: current.number, reason },
    }),
    db.insert(auditLog).values({
      id: newId(),
      tenantId,
      userId,
      action: "void",
      entity: "sale_note",
      entityId: id,
      data: { reason },
    }),
  ]);
  return getSaleNoteDetail(db, tenantId, id);
}
