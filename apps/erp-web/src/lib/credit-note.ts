import {
  CREDIT_NOTE_REASONS,
  type CreditableResponse,
  type CreditNoteReason,
  type IssueCreditNoteRequest,
  issueCreditNoteRequestSchema,
  type SalesDocument,
} from "@ticketya/erp-api/schemas/sales-documents";
import { decimal, sum, toAmount, toQuantity } from "@ticketya/erp-db/decimal";
import { type Currency, formatMoney, formatQuantity, parseAmount } from "./amounts";

/** What is on the screen, as text. Empty is what was not chosen or typed. */
export interface CreditNoteValues {
  reasonCode: CreditNoteReason | "";
  reason: string;
  returnsGoods: "yes" | "no" | "";
  /** By position of the line: units, or an amount, as the reason asks. */
  quantities: Record<number, string>;
  amounts: Record<number, string>;
}
export const EMPTY_CREDIT_NOTE: CreditNoteValues = {
  reasonCode: "",
  reason: "",
  returnsGoods: "",
  quantities: {},
  amounts: {},
};

/** A line of the document with what is left to credit of it. */
export type CreditableLine = Omit<SalesDocument["lines"][number], "quantity" | "total"> &
  CreditableResponse["lines"][number];

export const creditableLines = (document: SalesDocument, { lines }: CreditableResponse): CreditableLine[] =>
  document.lines.flatMap((line) => {
    const left = lines.find(({ position }) => position === line.position);
    return left && decimal(left.total).gt("0") ? [{ ...line, ...left }] : [];
  });

/** Those that the API takes for this document. */
export function reasonsFor(
  { type }: Pick<SalesDocument, "type">,
  { untouched }: Pick<CreditableResponse, "untouched">,
) {
  return (Object.keys(CREDIT_NOTE_REASONS) as CreditNoteReason[]).filter((code) => {
    const { credits } = CREDIT_NOTE_REASONS[code];
    // A discount after the sale is not for a boleta (R16 of docs/erp/einvoicing.md).
    return (credits !== "all" || untouched) && (credits !== "amount" || type === "factura");
  });
}

/** What is credited of a line: both null when what was typed is not right. */
type Taken = { line: CreditableLine } & ({ quantity: string; total: string } | { quantity: null; total: null });

/** The lines that a reason credits, with what was typed of each one. */
function taken(values: CreditNoteValues, lines: readonly CreditableLine[], currency: Currency): Taken[] {
  const credits = values.reasonCode && CREDIT_NOTE_REASONS[values.reasonCode].credits;
  return lines.flatMap((line): Taken[] => {
    if (!credits) return [];
    if (credits === "all") return [{ line, quantity: line.quantity, total: line.total }];
    const byAmount = credits === "amount";
    const text = ((byAmount ? values.amounts : values.quantities)[line.position] ?? "").trim();
    if (!text) return [];
    const number = byAmount ? parseAmount(text, "amount", currency) : parseAmount(text, "quantity");
    if (number && decimal(number).eq("0")) return [];
    const most = byAmount ? line.total : line.quantity;
    if (!number || decimal(number).gt(most)) return [{ line, quantity: null, total: null }];
    // As in `creditsOf` of the API: its part of what is left.
    return byAmount
      ? [{ line, quantity: number, total: toAmount(number) }]
      : [
          {
            line,
            quantity: number,
            total: toAmount(decimal(line.total).times(decimal(number)).div(decimal(line.quantity))),
          },
        ];
  });
}

/** Whether somebody has to say if the goods come back: only for some reasons, and never without stock. */
export const asksAboutGoods = (values: CreditNoteValues, lines: readonly CreditableLine[], currency: Currency) =>
  values.reasonCode !== "" &&
  CREDIT_NOTE_REASONS[values.reasonCode].goods &&
  taken(values, lines, currency).some(({ line }) => line.stock);

export interface CheckedCreditNote {
  errors: Record<string, string>;
  /** Null while something is wrong. */
  request: IssueCreditNoteRequest | null;
}

/** What to send, or what is wrong by field. That of a line is `line-<position>`. */
export function checkCreditNote(
  values: CreditNoteValues,
  lines: readonly CreditableLine[],
  currency: Currency,
): CheckedCreditNote {
  const { reasonCode } = values;
  if (!reasonCode) return { errors: { reasonCode: "Elige el motivo." }, request: null };
  const errors: Record<string, string> = {};
  const { credits, name } = CREDIT_NOTE_REASONS[reasonCode];
  const rows = taken(values, lines, currency);
  for (const { line, total } of rows) {
    if (total !== null) continue;
    const typed = parseAmount(values.quantities[line.position] ?? "", "quantity");
    errors[`line-${line.position}`] =
      credits === "amount"
        ? parseAmount(values.amounts[line.position] ?? "", "amount", currency)
          ? `Quedan ${formatMoney(line.total, currency)}.`
          : "Escribe el importe, como 12.50."
        : typed
          ? `Quedan ${formatQuantity(line.quantity)}.`
          : "Escribe la cantidad.";
  }
  if (rows.length === 0)
    errors.lines = credits === "amount" ? "Escribe cuánto descuentas." : "Escribe cuánto te devuelven.";
  const asks = asksAboutGoods(values, lines, currency);
  if (asks && !values.returnsGoods) errors.returnsGoods = "Dinos si vuelven.";
  if (values.reason.trim().length > 250) errors.reason = "Usa 250 letras como máximo.";
  if (Object.keys(errors).length > 0) return { errors, request: null };
  const parsed = issueCreditNoteRequestSchema.safeParse({
    reasonCode,
    // What SUNAT calls it says enough.
    reason: values.reason.trim() || name,
    returnsGoods: asks && values.returnsGoods === "yes",
    ...(credits === "quantity" && { lines: rows.map(({ line, quantity }) => ({ position: line.position, quantity })) }),
    ...(credits === "amount" && { lines: rows.map(({ line, total }) => ({ position: line.position, amount: total })) }),
  });
  return parsed.success ? { errors, request: parsed.data } : { errors: { reason: "Revisa este dato." }, request: null };
}

export interface CreditNoteEffect {
  total: string;
  /** What comes back, by product and warehouse. */
  stock: { key: string; description: string; warehouseId: string; added: string; before: string; after: string }[];
  /** Nobody said yet if the goods come back. */
  undecided: boolean;
  /** The debt before, once the other notes on their way take their part, and after this one. */
  owed: string;
  owes: string;
  /** Already paid: money of the customer, unless the register gave it back. */
  toReturn: string;
}

/** What will change once SUNAT accepts the note, as `applyCreditNote` of the API does it. */
export function creditNoteEffect(
  values: CreditNoteValues,
  lines: readonly CreditableLine[],
  { payment, currency }: Pick<SalesDocument, "payment" | "currency">,
  { pending, returnedAtRegister }: Pick<CreditableResponse, "pending" | "returnedAtRegister">,
): CreditNoteEffect {
  const rows = taken(values, lines, currency).flatMap(({ line, quantity, total }) =>
    total === null ? [] : [{ line, quantity, total }],
  );
  const asks = asksAboutGoods(values, lines, currency);
  const total = sum(rows.map((row) => row.total));
  const stock: CreditNoteEffect["stock"] = [];
  if (asks && values.returnsGoods === "yes") {
    for (const { line, quantity } of rows) {
      if (!line.stock) continue;
      const { warehouseId } = line.stock;
      const key = `${line.productId} ${warehouseId}`;
      const same = stock.find((row) => row.key === key);
      if (same) {
        same.added = toQuantity(decimal(same.added).plus(decimal(quantity)));
        same.after = toQuantity(decimal(same.after).plus(decimal(quantity)));
        continue;
      }
      const before = line.stock.quantity;
      const after = toQuantity(decimal(before).plus(decimal(quantity)));
      stock.push({ key, description: line.description, warehouseId, added: toQuantity(quantity), before, after });
    }
  }
  const left = decimal(payment?.balance ?? "0").minus(decimal(pending));
  const owed = left.lt("0") ? decimal("0") : left;
  const reduces = owed.lt(total) ? owed : total;
  return {
    total: toAmount(total),
    stock,
    undecided: asks && !values.returnsGoods,
    owed: toAmount(owed),
    owes: toAmount(owed.minus(reduces)),
    toReturn: returnedAtRegister ? "0.00" : toAmount(total.minus(reduces)),
  };
}
