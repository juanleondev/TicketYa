import type { DocumentStatusV1 } from "@ticketya/contracts";
import { type Database, schema, type Transaction } from "@ticketya/erp-db";
import { centsToAmount } from "@ticketya/erp-db/decimal";
import { and, eq, isNull } from "drizzle-orm";
import { inTransaction } from "../../src/lib/transaction";
import { LOST_DOCUMENT } from "../../src/services/register-sale-follow";
import { IN_REVIEW_REASONS } from "../../src/services/register-sale-reports";

const { company, recoveredDocument, registerSale, salesDocument } = schema;
type Row = typeof recoveredDocument.$inferInsert;

/** What happens with a document that TicketYa knows and the copy does not, or has in another way. */
export type Known = { tenantId: string; name: string; total: string; what: keyof typeof WHAT };
export const WHAT = {
  again: "its sale gets it again",
  with_void: "its sale gets it again when its void comes",
  person: "a person has to look at its sale",
  by_hand: "a person has to issue this credit note again, and it keeps its number",
  voided: "CHECK: its sale is already void here, without this document",
  other: "CHECK: in the copy its sale has another document",
  invalid: "CHECK: the copy has it as valid",
  no_business: "NOT LOADED: create its business and run this again before linking its store",
} as const;
/** Something to do before the ERP opens. */
export const isUrgent = ({ what }: Known) => ["voided", "other", "invalid", "no_business"].includes(what);

type Document = NonNullable<DocumentStatusV1["document"]>;
const isValid = ({ state }: Document) => state === "accepted" || state === "pending";

const isInConflict = ({ number, reason }: Document) => number !== null && reason === IN_REVIEW_REASONS.conflict;

/** The number is used, and the sale waits for a person: SUNAT refused it, or it does not stand for something else. */
function problemOf(document: Document): string | null {
  const { series, number, reason } = document;
  if (isValid(document) || isInConflict(document)) return null;
  // The sale had already lost it, and the reason says which one it was.
  if (number === null) return reason ?? "Su comprobante no quedó válido.";
  return `Antes de restaurar el respaldo tenía ${series}-${number}, que no quedó válido. ${reason ?? "Está anulado."}`;
}

function rowsOf(tenantId: string, { saleNoteId, document, creditNotes }: DocumentStatusV1): Row[] {
  // Without a number it was still waiting to be issued, unless it lost the one it had.
  if (!document || (document.number === null && !LOST_DOCUMENT.test(document.reason ?? ""))) return [];
  const { type, series, number } = document;
  const notes = creditNotes.flatMap(({ series, number, state, amount }) =>
    // One that SUNAT refused credits nothing, and its number is not used again: the series is past it.
    series && number && state !== "rejected"
      ? [{ tenantId, saleNoteId, type: `${type}_credit_note` as const, series, number, total: centsToAmount(amount) }]
      : [],
  );
  const issued = {
    ...{ tenantId, saleNoteId, type, series, number },
    issuedAt: document.issuedAt ? new Date(document.issuedAt) : null,
    total: centsToAmount(document.total),
    problem: problemOf(document),
    inConflict: isInConflict(document),
  };
  return [issued, ...notes];
}

async function isLoaded(tx: Transaction, { tenantId, series, number, saleNoteId }: Row): Promise<boolean> {
  const own = number
    ? and(eq(recoveredDocument.series, series ?? ""), eq(recoveredDocument.number, number))
    : and(eq(recoveredDocument.saleNoteId, saleNoteId), isNull(recoveredDocument.number));
  return (await tx.$count(recoveredDocument, and(eq(recoveredDocument.tenantId, tenantId), own))) > 0;
}

/**
 * Saves the documents of register sales that TicketYa knows and the copy does not have. When their sales come again,
 * or for those that are in the copy still without one, each gets its own: see `services/recovered-documents.ts`.
 */
export async function loadDocuments(
  db: Database,
  statuses: { tenantId: string; status: DocumentStatusV1 }[],
  { apply }: { apply: boolean },
): Promise<Known[]> {
  return inTransaction(db, async (tx) => {
    const businesses = new Set((await tx.select({ id: company.tenantId }).from(company)).map(({ id }) => id));
    const known: Known[] = [];
    for (const { tenantId, status } of statuses) {
      const [sale] = await tx
        .select({ status: registerSale.status, problem: registerSale.documentProblem, document: salesDocument })
        .from(registerSale)
        .leftJoin(
          salesDocument,
          and(eq(salesDocument.tenantId, registerSale.tenantId), eq(salesDocument.id, registerSale.documentId)),
        )
        .where(and(eq(registerSale.tenantId, tenantId), eq(registerSale.saleNoteId, status.saleNoteId)));
      for (const row of rowsOf(tenantId, status)) {
        const { series, number, total, problem } = row;
        const base = { tenantId, name: number ? `${series}-${number}` : "(none)", total };
        const isNote = row.type?.endsWith("_credit_note");
        if (!businesses.has(tenantId)) {
          known.push({ ...base, what: "no_business" });
          continue;
        }
        const [saved] =
          series && number
            ? await tx
                .select({ status: salesDocument.status })
                .from(salesDocument)
                .where(
                  and(
                    eq(salesDocument.tenantId, tenantId),
                    eq(salesDocument.series, series),
                    eq(salesDocument.number, number),
                  ),
                )
            : [];
        if (saved) {
          // Voided at SUNAT after the copy. The ones that wait are asked about.
          if (problem && saved.status === "accepted") known.push({ ...base, what: "invalid" });
          continue;
        }
        const current = sale?.document;
        let what: Known["what"] = "again";
        const wholeVoid = status.void !== null && total === centsToAmount(status.document?.total ?? 0);
        if (sale?.status === "voided" && !problem) what = "voided";
        else if (isNote) what = wholeVoid ? "with_void" : "by_hand";
        else if (current) {
          // Loaded by an earlier run, and somebody already issued another one.
          if (problem && (await isLoaded(tx, row))) continue;
          what = "other";
        } else if (problem || row.inConflict || (sale?.problem && sale.problem !== "other")) what = "person";
        known.push({
          ...base,
          name: current && !isNote ? `${base.name} (${current.series}-${current.number})` : base.name,
          what,
        });
        if (apply) await tx.insert(recoveredDocument).values(row).onConflictDoNothing();
      }
    }
    return known;
  });
}
