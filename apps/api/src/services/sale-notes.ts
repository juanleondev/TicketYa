import { type Database, schema } from "@ticketya/db";
import { computeSaleNoteTotals, lineTotal, newId, type SaleNoteInput, type SyncPushResponse } from "@ticketya/shared";
import { and, eq, inArray, sql } from "drizzle-orm";

const { domainEvent, paymentMethod, register, saleNote, saleNoteItem, saleNotePayment } = schema;

/**
 * Stores sale notes pushed from registers. Idempotent: notes that already
 * exist are reported as accepted so devices can safely retry.
 */
export async function pushSaleNotes(db: Database, tenantId: string, notes: SaleNoteInput[]): Promise<SyncPushResponse> {
  const result: SyncPushResponse = { accepted: [], rejected: [] };
  if (notes.length === 0) return result;

  const registerIds = [...new Set(notes.map((n) => n.registerId))];
  const [existing, registers, methods] = await Promise.all([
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
    db
      .select({ id: register.id, storeId: register.storeId, series: register.series })
      .from(register)
      .where(and(eq(register.tenantId, tenantId), inArray(register.id, registerIds))),
    db
      .select({ id: paymentMethod.id, name: paymentMethod.name })
      .from(paymentMethod)
      .where(eq(paymentMethod.tenantId, tenantId)),
  ]);

  const existingIds = new Set(existing.map((row) => row.id));
  const registerById = new Map(registers.map((row) => [row.id, row]));
  const methodNameById = new Map(methods.map((row) => [row.id, row.name]));

  for (const note of notes) {
    if (existingIds.has(note.id)) {
      result.accepted.push(note.id);
      continue;
    }

    const reg = registerById.get(note.registerId);
    if (!reg || reg.storeId !== note.storeId || reg.series !== note.series) {
      result.rejected.push({ id: note.id, reason: "Unknown register, store or series" });
      continue;
    }
    const unknownMethod = note.payments.find((p) => !methodNameById.has(p.paymentMethodId));
    if (unknownMethod) {
      result.rejected.push({ id: note.id, reason: `Unknown payment method ${unknownMethod.paymentMethodId}` });
      continue;
    }

    const totals = computeSaleNoteTotals(note.items, note.discount);
    try {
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
          }),
        ),
        db
          .update(register)
          .set({ lastNumber: sql`max(${register.lastNumber}, ${note.number})` })
          .where(and(eq(register.tenantId, tenantId), eq(register.id, note.registerId))),
        db.insert(domainEvent).values({
          id: newId(),
          tenantId,
          type: "sale_note.issued",
          aggregateId: note.id,
          payload: { id: note.id, series: note.series, number: note.number, total: totals.total },
        }),
      ]);
      result.accepted.push(note.id);
    } catch (error) {
      const message = String(error);
      if (message.includes("sale_note.id")) {
        // Same note pushed concurrently by a retry.
        result.accepted.push(note.id);
      } else if (message.includes("UNIQUE constraint failed")) {
        result.rejected.push({ id: note.id, reason: "Series and number already used" });
      } else {
        throw error;
      }
    }
  }

  return result;
}
