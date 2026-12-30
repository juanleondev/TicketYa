import { newId, schema } from "@ticketya/erp-db";
import { type Decimal, decimal, sum, toAmount, toQuantity, toUnitPrice } from "@ticketya/erp-db/decimal";
import { toLimaDateString } from "@ticketya/shared";
import { and, asc, eq, inArray } from "drizzle-orm";
import { lockBranchRow } from "../lib/branch-access";
import { fail } from "../lib/errors";
import { splitIgv, withoutIgv } from "../lib/igv";
import type { Write } from "../lib/write";
import {
  CREDIT_NOTE_REASONS,
  type CreditNoteReason,
  type IssueCreditNoteRequest,
  type SalesDocumentResponse,
} from "../schemas/sales-documents";
import { holdActiveBranch } from "./branches";
import { takeNumber } from "./document-series";
import {
  assertSunatTakesIt,
  issuerCopies,
  type SalesDocumentLineRow,
  type SalesDocumentRow,
  toResponse,
  totalsOf,
} from "./sales-documents";

const { company, salesDocument, salesDocumentLine, UNRESOLVED_STATUSES } = schema;

/** What is left to credit of a line. */
type Left = { line: SalesDocumentLineRow; quantity: Decimal; total: Decimal };
/** What a note credits of a line. */
type Credit = { line: SalesDocumentLineRow; quantity: string; total: string };

/**
 * Issues a credit note of a factura or a boleta that SUNAT accepted. Like them it is born `pending` and
 * never changes. **The stock and the debt wait** until SUNAT accepts the note: here nothing moves.
 *
 * The document stays locked, so that several notes together never credit more than it has.
 */
export async function issueCreditNote(
  w: Write,
  affectedId: string,
  input: IssueCreditNoteRequest,
): Promise<SalesDocumentResponse> {
  const { tx, tenantId, userId } = w;
  const affected = await lockBranchRow(w, salesDocument, affectedId, "Comprobante no encontrado.");
  if (affected.type !== "factura" && affected.type !== "boleta") {
    fail(409, "Una nota de crédito no se puede acreditar.");
  }
  if (affected.status !== "accepted") {
    fail(409, "Solo puedes emitir una nota de crédito de un comprobante que SUNAT aceptó.");
  }
  if (affected.type === "boleta" && input.reasonCode === "05") {
    fail(409, "SUNAT no permite descuentos después de la venta en una boleta.");
  }
  const { left, untouched } = await whatIsLeft(w, affected);
  const credits = creditsOf(input, left, untouched);

  const place = await holdActiveBranch(w, affected.branchId);
  const type = `${affected.type}_credit_note` as const;
  const { ruc, seriesId, series, number } = await takeNumber(w, affected.branchId, type);
  const [issuer] = await tx.select().from(company).where(eq(company.tenantId, tenantId));
  if (!issuer) throw new Error("The company is missing");

  const amounts = priceCredits(credits, affected.igvPercentage);
  const id = newId();
  const issuedAt = new Date();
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
      ...totalsOf(amounts),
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

  const saved = { document, lines, affected, receivable: null, instalments: [], payments: [] };
  assertSunatTakesIt(saved);
  await w.audit({
    action: "sales_document.created",
    entity: "sales_document",
    entityId: id,
    after: { affected: `${affected.series}-${affected.number}`, ...document },
  });
  return { document: toResponse(saved) };
}

/** Each line without what its notes credited, also those that SUNAT has not answered yet. */
async function whatIsLeft({ tx, tenantId }: Write, affected: SalesDocumentRow) {
  const lines = await tx
    .select()
    .from(salesDocumentLine)
    .where(and(eq(salesDocumentLine.tenantId, tenantId), eq(salesDocumentLine.documentId, affected.id)))
    .orderBy(asc(salesDocumentLine.position));
  const credited = await tx
    .select({
      lineId: salesDocumentLine.affectedLineId,
      quantity: salesDocumentLine.quantity,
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
    return left.map(({ line }) => ({ line, quantity: line.quantity, total: line.total }));
  }
  return input.lines.map((asked) => {
    const { position } = asked;
    const found = left.find(({ line }) => line.position === position);
    if (!found) fail(404, `El comprobante no tiene la línea ${position}.`);
    const { line, quantity, total } = found;
    if ("amount" in asked) {
      if (total.lt(asked.amount)) {
        fail(409, `De la línea ${position} quedan ${toAmount(total)} por acreditar.`);
      }
      return { line, quantity: "1.0000", total: toAmount(asked.amount) };
    }
    if (quantity.lt(asked.quantity)) {
      fail(409, `De la línea ${position} quedan ${quantity.toFixed()} por devolver.`);
    }
    // Its part of what is left, so that the last units take exactly the rest.
    return {
      line,
      quantity: toQuantity(asked.quantity),
      total: toAmount(total.times(decimal(asked.quantity)).div(quantity)),
    };
  });
}

/** A line credited in full keeps its amounts to the céntimo. */
function priceCredits(credits: Credit[], percentage: string) {
  const isWhole = ({ line, quantity, total }: Credit) => total === line.total && quantity === line.quantity;
  const partial = credits.filter((credit) => !isWhole(credit) && credit.line.igvType === "taxed");
  const split = splitIgv(
    partial.map(({ total }) => total),
    percentage,
  ).values();
  return credits.map((credit) => {
    const { line, quantity, total } = credit;
    const { igvType } = line;
    if (isWhole(credit)) {
      const { unitPrice, unitValue, value, igv } = line;
      return { line, igvType, quantity, unitPrice, unitValue, value, igv, total };
    }
    const { value, igv } = igvType === "taxed" ? (split.next().value ?? {}) : { value: total, igv: "0.00" };
    if (!value || !igv) throw new Error("A taxed line was not split");
    const unitPrice = toUnitPrice(decimal(total).div(decimal(quantity)));
    const unitValue = igvType === "taxed" ? toUnitPrice(withoutIgv(unitPrice, percentage)) : unitPrice;
    if ([value, unitValue].some((amount) => decimal(amount).eq("0"))) {
      fail(409, `El importe de la línea ${line.position} es demasiado pequeño para una nota de crédito.`);
    }
    return { line, igvType, quantity, unitPrice, unitValue, value, igv, total };
  });
}
