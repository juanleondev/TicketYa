import { type Database, schema } from "@ticketya/db";
import {
  computeSaleNoteTotals,
  formatSaleNoteNumber,
  type HeldSaleNotesQuery,
  type HeldSaleNotesResponse,
  type HeldSaleNotesSummary,
  lineTotal,
  newId,
  type SaleNoteInput,
} from "@ticketya/shared";
import { and, count, desc, eq, inArray, isNull, max, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { chunk } from "../lib/chunk";
import { fail, isUniqueViolation } from "../lib/errors";
import { insertSaleNote } from "./sale-notes";
import { storeLabel } from "./stores";

/**
 * Sales whose number another one already has. The register keeps them as "por revisar" and asks again
 * on each sync; a person decides in the panel whether each one is a sale to record or a repeated one.
 */

const { auditLog, heldSaleNote, paymentMethod, paymentVoucher, register, saleNote, store, user } = schema;

/** Length of `sale_note.note` in the contract with the ERP. */
const NOTE_MAX = 500;

type Resolution = (typeof heldSaleNote.$inferSelect)["resolution"];

/** Decision (null: none yet) on each of these sales that was held. */
export async function heldResolutions(db: Database, tenantId: string, ids: string[]): Promise<Map<string, Resolution>> {
  const rows = await db
    .select({ id: heldSaleNote.id, resolution: heldSaleNote.resolution })
    .from(heldSaleNote)
    .where(and(eq(heldSaleNote.tenantId, tenantId), inArray(heldSaleNote.id, ids)));
  return new Map(rows.map((row) => [row.id, row.resolution]));
}

/** Stores a sale apart, whole. False if its id belongs to another business: nothing was stored. */
export async function holdSaleNote(db: Database, tenantId: string, note: SaleNoteInput): Promise<boolean> {
  await db
    .insert(heldSaleNote)
    .values({
      id: note.id,
      tenantId,
      storeId: note.storeId,
      registerId: note.registerId,
      series: note.series,
      number: note.number,
      sellerId: note.sellerId,
      total: computeSaleNoteTotals(note.items, note.discount).total,
      issuedAt: new Date(note.issuedAt),
      data: note,
    })
    // Two tabs of the device pushing at once.
    .onConflictDoNothing();
  return (await heldResolutions(db, tenantId, [note.id])).has(note.id);
}

export async function getHeldSummary(db: Database, tenantId: string): Promise<HeldSaleNotesSummary> {
  const [row] = await db
    .select({ pending: count() })
    .from(heldSaleNote)
    .where(and(eq(heldSaleNote.tenantId, tenantId), isNull(heldSaleNote.resolution)));
  return { pending: row?.pending ?? 0 };
}

export async function listHeldSaleNotes(
  db: Database,
  tenantId: string,
  { page, pageSize, state }: HeldSaleNotesQuery,
): Promise<HeldSaleNotesResponse> {
  const resolver = alias(user, "resolver");
  const recorded = alias(saleNote, "recorded");
  const sameNumber = alias(saleNote, "same_number");
  const where = and(
    eq(heldSaleNote.tenantId, tenantId),
    state === "pending" ? isNull(heldSaleNote.resolution) : eq(heldSaleNote.resolution, state),
  );
  const [rows, [total], methods] = await Promise.all([
    db
      .select({
        held: heldSaleNote,
        storeName: storeLabel,
        registerName: register.name,
        sellerName: user.name,
        resolvedByName: resolver.name,
        sameNumberId: sameNumber.id,
        recordedSeries: recorded.series,
        recordedNumber: recorded.number,
      })
      .from(heldSaleNote)
      .innerJoin(store, eq(store.id, heldSaleNote.storeId))
      .innerJoin(register, eq(register.id, heldSaleNote.registerId))
      .innerJoin(user, eq(user.id, heldSaleNote.sellerId))
      .leftJoin(resolver, eq(resolver.id, heldSaleNote.resolvedBy))
      .leftJoin(recorded, and(eq(recorded.tenantId, tenantId), eq(recorded.id, heldSaleNote.id)))
      .leftJoin(
        sameNumber,
        and(
          eq(sameNumber.tenantId, tenantId),
          eq(sameNumber.series, heldSaleNote.series),
          eq(sameNumber.number, heldSaleNote.number),
        ),
      )
      .where(where)
      .orderBy(desc(heldSaleNote.issuedAt), desc(heldSaleNote.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db.select({ value: count() }).from(heldSaleNote).where(where),
    paymentMethodNames(db, tenantId),
  ]);

  const sales = rows.map((row) => ({ ...row, input: row.held.data as SaleNoteInput }));
  const voucherIds = sales.flatMap(({ input }) => input.payments.flatMap((p) => (p.voucherId ? [p.voucherId] : [])));
  const uploaded = new Set<string>();
  for (const ids of chunk(voucherIds, 90)) {
    const found = await db
      .select({ id: paymentVoucher.id })
      .from(paymentVoucher)
      .where(and(eq(paymentVoucher.tenantId, tenantId), inArray(paymentVoucher.id, ids)));
    for (const { id } of found) uploaded.add(id);
  }

  return {
    page,
    pageSize,
    total: total?.value ?? 0,
    saleNotes: sales.map(({ held, input, recordedSeries, recordedNumber, ...names }) => {
      const totals = computeSaleNoteTotals(input.items, input.discount);
      return {
        ...names,
        id: held.id,
        series: held.series,
        number: held.number,
        customerDocType: input.customer?.docType ?? null,
        customerDocNumber: input.customer?.docNumber ?? null,
        customerName: input.customer?.name ?? null,
        requestedDocument: input.requestedDocument ?? null,
        subtotal: totals.subtotal,
        itemsDiscount: totals.itemsDiscount,
        discount: totals.noteDiscount,
        total: totals.total,
        issuedAt: held.issuedAt.toISOString(),
        receivedAt: held.createdAt.toISOString(),
        tendered: input.tendered ?? null,
        note: input.note ?? null,
        items: input.items.map((item) => ({
          id: item.id,
          description: item.description,
          quantity: item.quantity,
          total: lineTotal(item),
        })),
        payments: input.payments.map((payment) => ({
          id: payment.id,
          paymentMethodName: methods.get(payment.paymentMethodId) ?? "",
          amount: payment.amount,
          reference: payment.reference ?? null,
          voucherId: payment.voucherId ?? null,
          voucherUploaded: payment.voucherId ? uploaded.has(payment.voucherId) : false,
        })),
        state: held.resolution ?? "pending",
        resolvedAt: held.resolvedAt?.toISOString() ?? null,
        discardReason: held.discardReason,
        recordedAs:
          recordedSeries !== null && recordedNumber !== null
            ? { series: recordedSeries, number: recordedNumber }
            : null,
      };
    }),
  };
}

async function paymentMethodNames(db: Database, tenantId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: paymentMethod.id, name: paymentMethod.name })
    .from(paymentMethod)
    .where(eq(paymentMethod.tenantId, tenantId));
  return new Map(rows.map((row) => [row.id, row.name]));
}

/**
 * Series for the sales recorded with a new number. Not the register's: its device takes the next
 * numbers on its own, without connection, and would repeat them again.
 */
async function recordedSeries(db: Database, tenantId: string): Promise<string> {
  const rows = await db.select({ series: register.series }).from(register).where(eq(register.tenantId, tenantId));
  const taken = new Set(rows.map((row) => row.series));
  let series = "REP";
  for (let i = 2; taken.has(series); i++) series = `REP${i}`;
  return series;
}

/** The note of the seller plus the number the customer has on paper, within what the ERP accepts. */
function noteWithPrintedNumber(note: SaleNoteInput): string {
  const printed = `Ticket impreso con el número ${formatSaleNoteNumber(note.series, note.number)}.`;
  const own = note.note?.trim().slice(0, NOTE_MAX - printed.length - 1);
  return own ? `${own} ${printed}` : printed;
}

/** Makes it a sale like any other, on its own date and with a new number. Again: nothing changes. */
export async function recordHeldSaleNote(db: Database, tenantId: string, userId: string, id: string): Promise<void> {
  const held = await db.query.heldSaleNote.findFirst({
    where: and(eq(heldSaleNote.tenantId, tenantId), eq(heldSaleNote.id, id)),
  });
  if (!held) fail(404, "Venta no encontrada.");
  if (held.resolution === "recorded") return;

  const input = held.data as SaleNoteInput;
  const [methods, series] = await Promise.all([paymentMethodNames(db, tenantId), recordedSeries(db, tenantId)]);
  for (let attempt = 1; ; attempt++) {
    const [last] = await db
      .select({ number: max(saleNote.number) })
      .from(saleNote)
      .where(and(eq(saleNote.tenantId, tenantId), eq(saleNote.series, series)));
    const number = (last?.number ?? 0) + 1;
    try {
      await insertSaleNote(db, tenantId, { ...input, series, number, note: noteWithPrintedNumber(input) }, methods, [
        db
          .update(heldSaleNote)
          .set({ resolution: "recorded", resolvedAt: new Date(), resolvedBy: userId, updatedAt: new Date() })
          .where(and(eq(heldSaleNote.tenantId, tenantId), eq(heldSaleNote.id, id))),
        db.insert(auditLog).values({
          id: newId(),
          tenantId,
          userId,
          registerId: held.registerId,
          action: "record_held",
          entity: "sale_note",
          entityId: id,
          data: { from: { series: held.series, number: held.number }, to: { series, number } },
        }),
      ]);
      return;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // Someone else recorded it meanwhile, or took the number for another one.
      if ((await heldResolutions(db, tenantId, [id])).get(id) === "recorded") return;
      if (attempt === 3 || !isUniqueViolation(error, "sale_note.series")) {
        fail(409, "No se pudo registrar la venta. Inténtalo de nuevo.");
      }
    }
  }
}

/** It was the same sale typed twice. Kept with the reason, and it can still be recorded. */
export async function discardHeldSaleNote(
  db: Database,
  tenantId: string,
  userId: string,
  id: string,
  reason: string,
): Promise<void> {
  const now = new Date();
  const pending = and(eq(heldSaleNote.tenantId, tenantId), eq(heldSaleNote.id, id), isNull(heldSaleNote.resolution));
  // Same transaction and condition, so the audit row exists exactly when it is discarded.
  const [, discarded] = await db.batch([
    db.insert(auditLog).select(
      db
        .select({
          id: sql<string>`${newId()}`.as("id"),
          tenantId: heldSaleNote.tenantId,
          userId: sql<string>`${userId}`.as("user_id"),
          registerId: heldSaleNote.registerId,
          action: sql<string>`'discard_held'`.as("action"),
          entity: sql<string>`'sale_note'`.as("entity"),
          entityId: sql<string>`${heldSaleNote.id}`.as("entity_id"),
          data: sql<string>`${JSON.stringify({ reason })}`.as("data"),
          createdAt: sql<Date>`${now.getTime()}`.as("created_at"),
        })
        .from(heldSaleNote)
        .where(pending),
    ),
    db
      .update(heldSaleNote)
      .set({ resolution: "discarded", resolvedAt: now, resolvedBy: userId, discardReason: reason, updatedAt: now })
      .where(pending)
      .returning({ id: heldSaleNote.id }),
  ]);
  if (discarded.length > 0) return;
  const resolution = (await heldResolutions(db, tenantId, [id])).get(id);
  if (resolution === undefined) fail(404, "Venta no encontrada.");
  if (resolution === "recorded") fail(409, "Esta venta ya se registró. Si no corresponde, anula la nota.");
}
