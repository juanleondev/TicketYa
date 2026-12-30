import { type Database, newId, schema } from "@ticketya/erp-db";
import { type Decimal, decimal, sum, toAmount, toQuantity, toUnitPrice } from "@ticketya/erp-db/decimal";
import { toLimaDateString } from "@ticketya/shared";
import { and, asc, eq, inArray, isNull, notInArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type BranchAccess, lockBranchRow } from "../lib/branch-access";
import { totalsOf } from "../lib/document-amounts";
import { fail } from "../lib/errors";
import { splitIgv, withoutIgv } from "../lib/igv";
import { inSnapshot } from "../lib/transaction";
import type { SystemWrite, Write } from "../lib/write";
import { isServiceUnit } from "../schemas/product-catalogs";
import {
  CREDIT_NOTE_REASONS,
  type CreditableResponse,
  type CreditNoteReason,
  type IssueCreditNoteRequest,
  type SalesDocumentResponse,
} from "../schemas/sales-documents";
import { holdActiveBranch } from "./branches";
import { type GivenNumber, takeAgain, takeNumber } from "./document-series";
import { holdProducts } from "./products";
import { creditReceivable, isCredited } from "./receivables";
import { recoveredNotesFor, takeRecovered } from "./recovered-documents";
import { isRegisterMoney } from "./register-sale-money";
import {
  assertSunatTakesIt,
  defaultWarehouse,
  issuerCopies,
  type SalesDocumentLineRow,
  type SalesDocumentRow,
  toResponse,
} from "./sales-documents";
import { moveStock, reverseStock } from "./stock";

const {
  company,
  FAILED_VOID_STATUSES,
  receivable,
  receivableCredit,
  salesDocument,
  salesDocumentLine,
  salesVoid,
  stockBalance,
  stockMovement,
  UNRESOLVED_STATUSES,
} = schema;

/** What is left to credit of a line. */
type Left = { line: SalesDocumentLineRow; quantity: Decimal; value: Decimal; igv: Decimal; total: Decimal };
/** What a note credits of a line. */
type Credit = { left: Left; quantity: string; total: string };

/** The type of a document that can have credit notes. */
function creditableType(affected: SalesDocumentRow) {
  if (affected.type !== "factura" && affected.type !== "boleta") {
    fail(409, "Una nota de crédito no se puede acreditar.");
  }
  if (affected.status !== "accepted") {
    fail(409, "Solo puedes emitir una nota de crédito de un comprobante que SUNAT aceptó.");
  }
  return affected.type;
}

/** What a new credit note could take of a document, and the stock that it would change. */
export const getCreditable = (
  db: Database,
  tenantId: string,
  branches: BranchAccess,
  id: string,
): Promise<CreditableResponse> =>
  inSnapshot(db, async (tx) => {
    const [affected] = await tx
      .select()
      .from(salesDocument)
      .where(
        and(eq(salesDocument.tenantId, tenantId), eq(salesDocument.id, id), branches.where(salesDocument.branchId)),
      );
    if (!affected) fail(404, "Comprobante no encontrado.");
    creditableType(affected);
    if (await hasOpenVoid(tx, tenantId, id)) fail(409, "Este comprobante tiene una anulación en curso.");
    const w = { tx, tenantId };
    const { left, untouched } = await whatIsLeft(w, affected);
    const unresolved = await tx
      .select({ total: salesDocument.total })
      .from(salesDocument)
      .where(
        and(
          eq(salesDocument.tenantId, tenantId),
          eq(salesDocument.affectedId, id),
          inArray(salesDocument.status, [...UNRESOLVED_STATUSES]),
        ),
      );
    const goods = left.flatMap(({ line }) =>
      line.productId && !isServiceUnit(line.unitSunatCode) ? [{ ...line, productId: line.productId }] : [],
    );
    const sold = goods.length > 0 ? await soldGoods(w, id) : [];
    // The same as when SUNAT accepts the note: see `applyCreditNote`.
    const fallback = sold.length < goods.length ? await defaultWarehouse(w, affected.branchId) : "";
    const balances =
      goods.length > 0
        ? await tx
            .select()
            .from(stockBalance)
            .where(
              and(
                eq(stockBalance.tenantId, tenantId),
                inArray(
                  stockBalance.productId,
                  goods.map(({ productId }) => productId),
                ),
              ),
            )
        : [];
    const stockOf = (position: number) => {
      const productId = goods.find((line) => line.position === position)?.productId;
      if (!productId) return null;
      const warehouseId = sold.find(({ sourceLine }) => sourceLine === String(position))?.warehouseId ?? fallback;
      const balance = balances.find((row) => row.productId === productId && row.warehouseId === warehouseId);
      return { warehouseId, quantity: balance?.quantity ?? "0.0000" };
    };
    const [money] = await tx
      .select({ atRegister: isRegisterMoney(salesDocument.tenantId, salesDocument.id) })
      .from(salesDocument)
      .where(and(eq(salesDocument.tenantId, tenantId), eq(salesDocument.id, id)));
    return {
      untouched,
      returnedAtRegister: money?.atRegister ?? false,
      pending: toAmount(sum(unresolved.map(({ total }) => total))),
      lines: left.map(({ line: { position }, quantity, total }) => ({
        position,
        quantity: toQuantity(quantity),
        total: toAmount(total),
        stock: stockOf(position),
      })),
    };
  });

/**
 * Issues a credit note of a factura or a boleta that SUNAT accepted. Like them it is born `pending` and
 * never changes. **The stock and the debt wait** until SUNAT accepts the note: see `applyCreditNote`.
 *
 * The document stays locked, so that several notes together never credit more than it has.
 */
export async function issueCreditNote(
  w: Write,
  affectedId: string,
  input: IssueCreditNoteRequest,
  /** The number and the date that it already had: see `after-restore typed`. */
  known?: GivenNumber,
): Promise<SalesDocumentResponse> {
  const { tx, tenantId, userId } = w;
  const affected = await lockBranchRow(w, salesDocument, affectedId, "Comprobante no encontrado.");
  const affectedType = creditableType(affected);
  if (affectedType === "boleta" && CREDIT_NOTE_REASONS[input.reasonCode].credits === "amount") {
    fail(409, "En una boleta solo puedes acreditar devoluciones y anulaciones.");
  }
  if (await hasOpenVoid(tx, tenantId, affectedId)) fail(409, "Este comprobante tiene una anulación en curso.");
  const { left, untouched } = await whatIsLeft(w, affected);
  const credits = creditsOf(input, left, untouched);

  // Goods sold by a branch may come back after it was closed.
  const place = await holdActiveBranch(w, affected.branchId, { includeInactive: true });
  const type = `${affectedType}_credit_note` as const;
  const amounts = priceCredits(credits, affected.igvPercentage);
  const totals = totalsOf(amounts);
  const had = await recoveredNotesFor(w, affectedId);
  const recovered = known ? undefined : had.find(({ total }) => total === totals.total);
  const given = known ?? recovered;
  const missing = sum([totals.total, ...had.map(({ total }) => total)]);
  if (had.length > 0 && !given && missing.gt(sum(left.map(({ total }) => total)))) {
    const names = had.map(({ series, number, total }) => `${series}-${number} por S/ ${total}`).join(" y ");
    fail(409, `Esta venta ya tenía notas de crédito hechas en el ERP: ${names}. Emítelas otra vez antes de otra.`);
  }
  const { ruc, seriesId, series, number } = given
    ? await takeAgain(w, type, given)
    : await takeNumber(w, affected.branchId, type, { includeInactive: true });
  const [issuer] = await tx.select().from(company).where(eq(company.tenantId, tenantId));
  if (!issuer) throw new Error("The company is missing");

  const id = newId();
  const issuedAt = given?.issuedAt ?? new Date();
  const { customerId, customerDocType, customerDocNumber, customerName, customerAddress } = affected;
  const [document] = await tx
    .insert(salesDocument)
    .values({
      id,
      tenantId,
      branchId: affected.branchId,
      type,
      seriesId,
      series,
      number,
      issuedAt,
      issueDate: toLimaDateString(issuedAt),
      soldAt: issuedAt,
      issuedBy: userId,
      issuerRuc: ruc,
      ...issuerCopies(issuer, place),
      affectedId: affected.id,
      reasonCode: input.reasonCode,
      reason: input.reason,
      // The same customer, currency and rates as what it credits, whatever they are today.
      ...{ customerId, customerDocType, customerDocNumber, customerName, customerAddress },
      currency: affected.currency,
      exchangeRate: affected.exchangeRate,
      igvPercentage: affected.igvPercentage,
      ...totals,
      movesStock: input.returnsGoods,
    })
    .returning();
  if (!document) throw new Error("The credit note was not inserted");
  const lines = await tx
    .insert(salesDocumentLine)
    .values(
      amounts.map(({ line, ...amount }, index) => ({
        tenantId,
        documentId: id,
        position: index + 1,
        affectedLineId: line.id,
        productId: line.productId,
        code: line.code,
        sunatCode: line.sunatCode,
        description: line.description,
        unitName: line.unitName,
        unitSunatCode: line.unitSunatCode,
        ...amount,
      })),
    )
    .returning();
  lines.sort((a, b) => a.position - b.position);

  const none = { lastVoid: null, receivable: null, instalments: [], payments: [], creditRows: [], guides: [] };
  const saved = { document, lines, affected, ...none };
  assertSunatTakesIt(saved);
  // Neither is of a note: it is not paid, and nothing was sold.
  const { paymentCondition: _payment, soldAt: _soldAt, ...after } = document;
  await w.audit({
    action: "sales_document.created",
    entity: "sales_document",
    entityId: id,
    after: { affected: `${affected.series}-${affected.number}`, ...after },
  });
  if (recovered) await takeRecovered(w, recovered, id);
  return { document: toResponse(saved) };
}

/**
 * What follows from a credit note once SUNAT accepts it: the goods come back, if they do, and the debt goes
 * down. Call it with the note locked, in the transaction that marks it as `accepted`. It can be called
 * again: the second time does nothing.
 */
export async function applyCreditNote(w: SystemWrite, note: SalesDocumentRow): Promise<void> {
  const { tx, tenantId } = w;
  const { affectedId } = note;
  if (!affectedId || (await isCredited(w, note.id))) return;
  // So that it is not undone at the same time.
  const sale = and(eq(salesDocument.tenantId, tenantId), eq(salesDocument.id, affectedId));
  await tx.select({ id: salesDocument.id }).from(salesDocument).where(sale).for("no key update");
  // Undone while SUNAT had the note: everything already came back.
  if (await isCredited(w, affectedId)) return;
  const goods = note.movesStock ? await goodsOf(w, note.id) : [];
  // Before the customer, whom the debt locks: see "Order of the locks" in the README.
  await holdProducts(
    tx,
    tenantId,
    goods.map(({ productId }) => productId),
    { includeInactive: true },
  );
  await creditReceivable(w, note, affectedId);
  if (goods.length === 0) return;

  const sold = await soldGoods(w, affectedId);
  const originalOf = (soldLine: number | null) => sold.find(({ sourceLine }) => sourceLine === String(soldLine));
  // Those that left with something else, such as a guide, come back to where the branch sells from.
  const fallback = goods.every(({ soldLine }) => originalOf(soldLine)) ? "" : await defaultWarehouse(w, note.branchId);
  await moveStock(
    w,
    // Whoever issued it had the goods, and somebody may have counted them before SUNAT answered.
    { type: "credit_note", id: note.id, occurredAt: note.issuedAt },
    goods.map(({ position, productId, quantity, soldLine }) => {
      const original = originalOf(soldLine);
      return {
        line: String(position),
        productId,
        warehouseId: original?.warehouseId ?? fallback,
        reason: "sale_return" as const,
        quantity,
        ...(original && { unitCost: original.unitCost }),
      };
    }),
    // They came back whatever was closed since.
    { alreadyHappened: true },
  );
}

/**
 * Undoes a sale whose document has no validity (SUNAT never took it, or it was voided):
 * its goods come back, nothing more is owed, and what was paid is money to give back. A
 * sale that stands goes through it too: it is issued again as a new one. Call it with the document locked,
 * in the transaction that changes its status, and before locking products, customers or stock. The second time,
 * or with a credit note, it does nothing. `backAt`: when the goods were back, now by default. `neverMoved`: they never
 * left the shelf. Both are for who counted them meanwhile: see "Counts" in the README.
 */
export async function undoSale(
  w: SystemWrite,
  sale: SalesDocumentRow,
  { backAt, neverMoved }: { backAt?: Date; neverMoved?: boolean } = {},
): Promise<void> {
  const { tx, tenantId } = w;
  if (sale.affectedId || (await isCredited(w, sale.id))) return;
  // Its goods and its debt would come back twice.
  const applied = await tx
    .select({ id: receivableCredit.id })
    .from(receivableCredit)
    .innerJoin(receivable, and(eq(receivable.tenantId, tenantId), eq(receivable.id, receivableCredit.receivableId)))
    .where(and(eq(receivableCredit.tenantId, tenantId), eq(receivable.documentId, sale.id)))
    .limit(1);
  if (applied.length > 0) throw new Error("A sale with an accepted credit note cannot be undone");
  const source = { type: "sales_document", id: sale.id } as const;
  const moved = await tx
    .select({ productId: stockMovement.productId })
    .from(stockMovement)
    .where(
      and(
        eq(stockMovement.tenantId, tenantId),
        eq(stockMovement.sourceType, source.type),
        eq(stockMovement.sourceId, source.id),
        isNull(stockMovement.reversesId),
      ),
    );
  // Before the customer, whom the debt locks: see "Order of the locks" in the README.
  await holdProducts(
    tx,
    tenantId,
    moved.map(({ productId }) => productId),
    // `reverseStock` asks for the same: raising it after the customer could deadlock.
    { includeInactive: true, lock: neverMoved ? "no key update" : "share" },
  );
  await creditReceivable(w, sale, sale.id);
  await reverseStock(w, { ...source, occurredAt: backAt }, undefined, { neverMoved });
}

/** Whether it is voided or may still be: SUNAT could undo the same sale twice. Lock the document first. */
export const hasOpenVoid = async (tx: Write["tx"], tenantId: string, documentId: string): Promise<boolean> =>
  (await tx.$count(
    salesVoid,
    and(
      eq(salesVoid.tenantId, tenantId),
      eq(salesVoid.documentId, documentId),
      notInArray(salesVoid.status, [...FAILED_VOID_STATUSES]),
    ),
  )) > 0;

/** What moved when it was sold. `sourceLine` is the position of its line. */
const soldGoods = ({ tx, tenantId }: Pick<Write, "tx" | "tenantId">, saleId: string) =>
  tx
    .select()
    .from(stockMovement)
    .where(
      and(
        eq(stockMovement.tenantId, tenantId),
        eq(stockMovement.sourceType, "sales_document"),
        eq(stockMovement.sourceId, saleId),
        isNull(stockMovement.reversesId),
      ),
    );

/** The lines of a note that have stock, each with the line of the sale that it credits. */
async function goodsOf({ tx, tenantId }: Pick<Write, "tx" | "tenantId">, noteId: string) {
  const sale = alias(salesDocumentLine, "sale");
  const rows = await tx
    .select({ line: salesDocumentLine, soldLine: sale.position })
    .from(salesDocumentLine)
    .innerJoin(sale, and(eq(sale.tenantId, salesDocumentLine.tenantId), eq(sale.id, salesDocumentLine.affectedLineId)))
    .where(and(eq(salesDocumentLine.tenantId, tenantId), eq(salesDocumentLine.documentId, noteId)))
    .orderBy(asc(salesDocumentLine.position));
  return rows.flatMap(({ line: { position, productId, quantity, unitSunatCode }, soldLine }) =>
    productId && !isServiceUnit(unitSunatCode) ? [{ position, productId, quantity, soldLine }] : [],
  );
}

/** Each line without what its notes credited, also those that SUNAT has not answered yet. */
export async function whatIsLeft({ tx, tenantId }: Pick<Write, "tx" | "tenantId">, affected: SalesDocumentRow) {
  const lines = await tx
    .select()
    .from(salesDocumentLine)
    .where(and(eq(salesDocumentLine.tenantId, tenantId), eq(salesDocumentLine.documentId, affected.id)))
    .orderBy(asc(salesDocumentLine.position));
  const credited = await tx
    .select({
      lineId: salesDocumentLine.affectedLineId,
      quantity: salesDocumentLine.quantity,
      value: salesDocumentLine.value,
      igv: salesDocumentLine.igv,
      total: salesDocumentLine.total,
      reasonCode: salesDocument.reasonCode,
    })
    .from(salesDocument)
    .innerJoin(
      salesDocumentLine,
      and(eq(salesDocumentLine.tenantId, salesDocument.tenantId), eq(salesDocumentLine.documentId, salesDocument.id)),
    )
    .where(
      and(
        eq(salesDocument.tenantId, tenantId),
        eq(salesDocument.affectedId, affected.id),
        // A rejected one credited nothing.
        inArray(salesDocument.status, [...UNRESOLVED_STATUSES, "accepted"]),
      ),
    );
  const left = lines.map((line): Left => {
    const mine = credited.filter(({ lineId }) => lineId === line.id);
    // Lowering the price takes no units.
    const units = mine.filter(
      ({ reasonCode }) => CREDIT_NOTE_REASONS[reasonCode as CreditNoteReason].credits !== "amount",
    );
    return {
      line,
      quantity: decimal(line.quantity).minus(sum(units.map(({ quantity }) => quantity))),
      value: decimal(line.value).minus(sum(mine.map(({ value }) => value))),
      igv: decimal(line.igv).minus(sum(mine.map(({ igv }) => igv))),
      total: decimal(line.total).minus(sum(mine.map(({ total }) => total))),
    };
  });
  return { left, untouched: credited.length === 0 };
}

function creditsOf(input: IssueCreditNoteRequest, left: Left[], untouched: boolean): Credit[] {
  if (!("lines" in input)) {
    if (!untouched) {
      fail(409, "Este comprobante ya tiene una nota de crédito. Para lo que queda, elige una devolución por ítem.");
    }
    return left.map((row) => ({ left: row, quantity: row.line.quantity, total: row.line.total }));
  }
  return input.lines.map((asked) => {
    const { position } = asked;
    const found = left.find(({ line }) => line.position === position);
    if (!found) fail(404, `El comprobante no tiene la línea ${position}.`);
    const { quantity, total } = found;
    if ("amount" in asked) {
      if (total.lt(asked.amount)) {
        fail(409, `De la línea ${position} quedan ${toAmount(total)} por acreditar.`);
      }
      return { left: found, quantity: "1.0000", total: toAmount(asked.amount) };
    }
    if (quantity.lt(asked.quantity)) {
      fail(409, `De la línea ${position} quedan ${quantity.toFixed()} por devolver.`);
    }
    if (total.eq("0")) {
      fail(409, `La línea ${position} ya se acreditó por completo. Si los productos volvieron, ajusta su stock.`);
    }
    // Its part of what is left, so that the last units take exactly the rest.
    return {
      left: found,
      quantity: toQuantity(asked.quantity),
      total: toAmount(total.times(decimal(asked.quantity)).div(quantity)),
    };
  });
}

/**
 * What finishes a line takes exactly what is left of its base and its IGV. The rest is split like a sale,
 * but never takes more than that: rounding each note on its own would credit more IGV than was charged.
 */
function priceCredits(credits: Credit[], percentage: string) {
  const split = splitIgv(
    credits.filter(({ left }) => left.line.igvType === "taxed").map(({ total }) => total),
    percentage,
  ).values();
  return credits.map(({ left, quantity, total }) => {
    const { line } = left;
    const { igvType } = line;
    let value = decimal(total);
    if (igvType === "taxed") {
      const own = split.next().value;
      if (!own) throw new Error("A taxed line was not split");
      const least = value.minus(left.igv);
      value = left.total.eq(total) ? left.value : decimal(own.value);
      if (value.gt(left.value)) value = left.value;
      if (value.lt(least)) value = least;
    }
    const igv = decimal(total).minus(value);
    const whole = line.quantity === quantity && line.total === total;
    const unitPrice = whole ? line.unitPrice : toUnitPrice(decimal(total).div(decimal(quantity)));
    const unitValue = whole
      ? line.unitValue
      : igvType === "taxed"
        ? toUnitPrice(withoutIgv(unitPrice, percentage))
        : unitPrice;
    if (value.lte("0") || decimal(unitValue).eq("0") || (igvType === "taxed" && igv.lte("0"))) {
      fail(409, `El importe de la línea ${line.position} es demasiado pequeño para una nota de crédito.`);
    }
    return { line, igvType, quantity, unitPrice, unitValue, value: toAmount(value), igv: toAmount(igv), total };
  });
}
