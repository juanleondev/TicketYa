import { type Database, schema } from "@ticketya/erp-db";
import { type Decimal, decimal, sum, toAmount } from "@ticketya/erp-db/decimal";
import { toLimaDateString } from "@ticketya/shared";
import { and, asc, eq, isNull } from "drizzle-orm";
import { lockBranchRow } from "../lib/branch-access";
import { conflicts, fail } from "../lib/errors";
import type { Write } from "../lib/write";
import { isServiceUnit } from "../schemas/product-catalogs";
import {
  highest,
  IGV_TOLERANCE,
  lowest,
  returnedAmounts,
  type SupplierCreditNote,
  type SupplierCreditNoteRequest,
  type VoidRequest,
} from "../schemas/purchases";
import { creditPayable, uncreditPayable } from "./payables";
import { holdProducts } from "./products";
import { goodsMovedOn, moveStock, reverseStock, type StockShortage } from "./stock";

const { purchase, purchaseLine, supplierCreditNote, supplierCreditNoteLine } = schema;

const PURCHASE_NOT_FOUND = "Compra no encontrada.";
const onConflict = conflicts({
  supplier_credit_note_document_idx: "Esta nota de crédito del proveedor ya está registrada.",
});

/** Of one purchase, the oldest first. Check first that they may read the purchase. */
export async function creditNotesOf(
  db: Pick<Database, "select">,
  tenantId: string,
  purchaseId: string,
): Promise<SupplierCreditNote[]> {
  const rows = await db
    .select({ note: supplierCreditNote, line: supplierCreditNoteLine })
    .from(supplierCreditNote)
    .innerJoin(
      supplierCreditNoteLine,
      and(
        eq(supplierCreditNoteLine.tenantId, supplierCreditNote.tenantId),
        eq(supplierCreditNoteLine.creditNoteId, supplierCreditNote.id),
      ),
    )
    .where(
      and(
        eq(supplierCreditNote.tenantId, tenantId),
        eq(supplierCreditNote.purchaseId, purchaseId),
        isNull(supplierCreditNote.deletedAt),
      ),
    )
    .orderBy(asc(supplierCreditNote.id), asc(supplierCreditNoteLine.id));
  const notes = new Map<string, SupplierCreditNote>();
  for (const { note, line } of rows) {
    const { id, series, number, issueDate, returnedDate, base, taxableBase, igv, total } = note;
    const { createdBy, createdAt, voidedAt, voidedBy, voidReason } = note;
    const found = notes.get(id) ?? {
      ...{ id, series, number, issueDate, returnedDate, base, taxableBase, igv, total, createdBy },
      createdAt: createdAt.toISOString(),
      voidedAt: voidedAt?.toISOString() ?? null,
      voidedBy,
      voidReason,
      lines: [],
    };
    found.lines.push({ purchaseLineId: line.purchaseLineId, quantity: line.quantity });
    notes.set(id, found);
  }
  return [...notes.values()];
}

/** The ones that count: a void one gave nothing back. */
export const activeNotes = (notes: readonly SupplierCreditNote[]) => notes.filter((note) => note.voidedAt === null);

/** How much of each line of the purchase went back. */
export function returnedByLine(notes: readonly SupplierCreditNote[]): Map<string, Decimal> {
  const returned = new Map<string, Decimal>();
  for (const { purchaseLineId, quantity } of activeNotes(notes).flatMap((note) => note.lines)) {
    returned.set(purchaseLineId, (returned.get(purchaseLineId) ?? decimal("0")).plus(decimal(quantity)));
  }
  return returned;
}

/** Goods that go back to the supplier: they leave the stock and are taken off the debt. The last cost stays. */
export async function registerSupplierCreditNote(
  w: Write,
  purchaseId: string,
  input: SupplierCreditNoteRequest,
): Promise<{ shortages: StockShortage[] }> {
  const { tx, tenantId, userId, audit } = w;
  // With it locked, two notes cannot return the same units.
  const bought = await lockBranchRow(w, purchase, purchaseId, PURCHASE_NOT_FOUND);
  if (bought.status === "draft") fail(409, "Es un borrador: todavía no hay nada que devolver.");
  if (bought.status === "void") fail(409, "Esta compra está anulada.");
  const { supplierId, base, taxableBase, igv, issueDate, receivedDate, registeredAt } = bought;
  if (!supplierId || !base || !taxableBase || !igv || !issueDate || !receivedDate) {
    throw new Error("A registered purchase is not complete");
  }
  const today = toLimaDateString(new Date());
  const returnedDate = input.returnedDate ?? today;
  if (input.series === null && bought.documentType !== "other") fail(400, "Escribe la serie de la nota de crédito.");
  if (input.issueDate > today) fail(400, "La fecha de emisión no puede ser futura.");
  if (input.issueDate < issueDate) fail(400, "La nota de crédito no puede ser anterior a la compra.");
  if (returnedDate > today) fail(400, "La fecha de devolución no puede ser futura.");
  if (returnedDate < receivedDate) fail(400, "La devolución no puede ser anterior al ingreso de los productos.");

  const lines = await tx
    .select()
    .from(purchaseLine)
    .where(
      and(eq(purchaseLine.tenantId, tenantId), eq(purchaseLine.purchaseId, purchaseId), isNull(purchaseLine.deletedAt)),
    )
    .orderBy(asc(purchaseLine.position));
  const active = activeNotes(await creditNotesOf(tx, tenantId, purchaseId));
  const returned = returnedByLine(active);
  const returning = input.lines.map(({ purchaseLineId, quantity }) => {
    const line = lines.find(({ id }) => id === purchaseLineId);
    if (!line) fail(404, "Ese producto no es de esta compra.");
    const before = returned.get(line.id) ?? decimal("0");
    const units = decimal(line.quantity).minus(before);
    if (decimal(quantity).gt(units)) {
      fail(409, `No puedes devolver ${quantity} de "${line.productName}": quedan ${units.toFixed()} por devolver.`);
    }
    returned.set(line.id, before.plus(decimal(quantity)));
    return { line, quantity };
  });
  const left = (field: "base" | "taxableBase" | "igv", bought: string) =>
    toAmount(decimal(bought).minus(sum(active.map((note) => note[field]))));
  const rest = {
    base: left("base", base),
    // The bases that were printed may add up to some cents more.
    taxableBase: highest(left("taxableBase", taxableBase), "0"),
    igv: left("igv", igv),
  };
  const share = returnedAmounts(
    { base, taxableBase, igv },
    lines.map((line) => ({
      quantity: line.quantity,
      unitCost: line.unitCost ?? "0",
      igvType: line.igvType ?? "taxed",
      returned: returning.find((one) => one.line.id === line.id)?.quantity ?? "0",
    })),
  );
  // The last one gives back all that is left, so no cents stay owed. The others never more than that.
  const isLast = lines.every((line) => decimal(line.quantity).eq(returned.get(line.id) ?? "0"));
  const calculated = isLast
    ? rest
    : {
        base: lowest(share.base, rest.base),
        taxableBase: lowest(share.taxableBase, rest.taxableBase),
        igv: lowest(share.igv, rest.igv),
      };
  const printed = (field: "base" | "igv", name: string) => {
    const amount = decimal(input[field] ?? calculated[field]);
    const isClose = amount.minus(decimal(calculated[field])).abs().lte(decimal(IGV_TOLERANCE));
    if (!isClose || amount.gt(decimal(rest[field]))) {
      fail(400, `${name} de la nota no coincide con el calculado, ${calculated[field]}. Revisa las cantidades.`);
    }
    return toAmount(amount);
  };
  const amounts = { base: printed("base", "El importe sin IGV"), igv: printed("igv", "El IGV") };
  const onlyTaxed = returning.every(({ line }) => line.igvType === "taxed");
  const total = toAmount(decimal(amounts.base).plus(decimal(amounts.igv)));

  const [note] = await tx
    .insert(supplierCreditNote)
    .values({
      ...{ tenantId, purchaseId, supplierId, returnedDate, total, createdBy: userId },
      ...amounts,
      taxableBase: onlyTaxed ? amounts.base : lowest(calculated.taxableBase, amounts.base),
      series: input.series,
      number: input.number,
      issueDate: input.issueDate,
    })
    .returning()
    .catch(onConflict);
  if (!note) throw new Error("The credit note was not saved");
  await tx
    .insert(supplierCreditNoteLine)
    .values(
      returning.map(({ line, quantity }) => ({ tenantId, creditNoteId: note.id, purchaseLineId: line.id, quantity })),
    );
  await creditPayable(w, purchaseId, note.id, total);
  const products = await holdProducts(
    tx,
    tenantId,
    returning.map(({ line }) => line.productId),
    { includeInactive: true },
  );
  // Goods that came and left on the day the purchase was typed: they did not leave before it.
  const leftOn = goodsMovedOn(returnedDate);
  const isSameDay = registeredAt && toLimaDateString(registeredAt) === returnedDate;
  const { shortages } = await moveStock(
    w,
    { type: "supplier_credit_note", id: note.id, occurredAt: leftOn && isSameDay ? registeredAt : leftOn },
    returning
      .filter(({ line }) => !isServiceUnit(products.get(line.productId)?.unit.sunatCode ?? ""))
      .map(({ line, quantity }) => ({
        line: line.id,
        productId: line.productId,
        warehouseId: bought.warehouseId,
        reason: "purchase_return",
        quantity,
        unitCost: line.netCostPen,
      })),
  );
  await audit({
    action: "supplier_credit_note.registered",
    entity: "supplier_credit_note",
    entityId: note.id,
    before: null,
    after: {
      ...note,
      currency: bought.currency,
      purchase: [bought.series, bought.number].filter(Boolean).join("-"),
      lines: returning.map(({ line, quantity }) => ({ productName: line.productName, quantity })),
    },
  });
  return { shortages };
}

/** The goods and the debt come back. The note and everything it did stay. */
export async function voidSupplierCreditNote(
  w: Write,
  purchaseId: string,
  noteId: string,
  { reason }: VoidRequest,
): Promise<{ shortages: StockShortage[] }> {
  const { tx, tenantId, userId, audit } = w;
  await lockBranchRow(w, purchase, purchaseId, PURCHASE_NOT_FOUND);
  const isIt = and(
    eq(supplierCreditNote.tenantId, tenantId),
    eq(supplierCreditNote.id, noteId),
    eq(supplierCreditNote.purchaseId, purchaseId),
    isNull(supplierCreditNote.deletedAt),
  );
  const [before] = await tx.select().from(supplierCreditNote).where(isIt);
  if (!before) fail(404, "Nota de crédito no encontrada.");
  if (before.voidedAt) fail(409, "Esta nota de crédito ya está anulada.");
  const [after] = await tx
    .update(supplierCreditNote)
    .set({ voidedAt: new Date(), voidedBy: userId, voidReason: reason })
    .where(isIt)
    .returning();
  await uncreditPayable(w, purchaseId, noteId);
  const { shortages } = await reverseStock(w, { type: "supplier_credit_note", id: noteId });
  await audit({
    action: "supplier_credit_note.voided",
    entity: "supplier_credit_note",
    entityId: noteId,
    before,
    after,
  });
  return { shortages };
}
