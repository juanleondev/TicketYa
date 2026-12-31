import {
  IGV_TOLERANCE,
  type Purchase,
  returnedAmounts,
  type SupplierCreditNoteRequest,
  supplierCreditNoteRequestSchema,
} from "@ticketya/erp-api/schemas/purchases";
import { decimal, toAmount } from "@ticketya/erp-db/decimal";

/** What is on the screen, as text. Empty is what was not typed. */
export interface NoteValues {
  series: string;
  number: string;
  issueDate: string;
  returnedDate: string;
  /** The ones printed on the note, when they are not the calculated ones. */
  total: string;
  igv: string;
  /** By line of the purchase. */
  quantities: Record<string, string>;
}

export const EMPTY_NOTE: NoteValues = {
  series: "",
  number: "",
  issueDate: "",
  returnedDate: "",
  total: "",
  igv: "",
  quantities: {},
};

type Line = Purchase["lines"][number];

/** What is left to return, without the zeros of the database. */
export const remainingOf = ({ quantity, returned }: Line) => decimal(quantity).minus(decimal(returned)).toFixed();

/** The lines that still have something to return. */
export const returnable = ({ status, lines }: Purchase) =>
  status === "registered" ? lines.filter((line) => decimal(remainingOf(line)).gt("0")) : [];

const isNumber = (text: string | undefined) => text !== undefined && /^\d+(\.\d+)?$/.test(text);

/** The amounts of what can be read so far: the calculated ones, and those that count. */
export function noteTotals(purchase: Purchase, values: NoteValues) {
  const calculated = returnedAmounts(
    { base: purchase.base ?? "0", taxableBase: purchase.taxableBase ?? "0", igv: purchase.igv ?? "0" },
    purchase.lines.map(({ id, quantity, unitCost, igvType }) => {
      const typed = values.quantities[id];
      return {
        quantity,
        unitCost: unitCost ?? "0",
        igvType: igvType ?? "taxed",
        returned: typed && isNumber(typed) ? typed : "0",
      };
    }),
  );
  const total = toAmount(decimal(calculated.base).plus(decimal(calculated.igv)));
  const igv = isNumber(values.igv) ? toAmount(values.igv) : calculated.igv;
  return {
    calculated: { total, igv: calculated.igv },
    igv,
    /** What is left of the total without its IGV, as the API takes it. */
    base: toAmount(decimal(isNumber(values.total) ? values.total : total).minus(decimal(igv))),
  };
}

const MESSAGES: Record<string, string> = {
  series: "Escribe la serie, como F001.",
  number: "Escribe el número.",
  issueDate: "Escribe la fecha como dd/mm/aaaa.",
  returnedDate: "Escribe la fecha como dd/mm/aaaa.",
  total: "Escríbelo así: 1250.50.",
  base: "Escríbelo así: 1250.50.",
  igv: "Escríbelo así: 1250.50.",
};

const orNull = (text: string) => text.trim() || null;

/** What to send, or what is wrong by field. That of a line is `<line>.quantity`. */
export function checkNote(
  purchase: Purchase,
  values: NoteValues,
  today: string,
): { request: SupplierCreditNoteRequest | null; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const returning = purchase.lines.flatMap((line) => {
    const quantity = values.quantities[line.id]?.trim() ?? "";
    return quantity && !/^0+(\.0+)?$/.test(quantity) ? [{ line, quantity }] : [];
  });
  const { calculated, base, igv } = noteTotals(purchase, values);
  const typed = Boolean(values.total.trim() || values.igv.trim());
  const isRead = (text: string) => !text.trim() || isNumber(text);
  const parsed = supplierCreditNoteRequestSchema.safeParse({
    series: orNull(values.series),
    number: values.number,
    issueDate: values.issueDate,
    returnedDate: orNull(values.returnedDate),
    base: typed ? base : null,
    igv: typed ? igv : null,
    lines: returning.map(({ line, quantity }) => ({ purchaseLineId: line.id, quantity })),
  });
  for (const { path } of parsed.error?.issues ?? []) {
    const [field = "", index] = path.map(String);
    const line = field === "lines" && index ? returning[Number(index)]?.line : undefined;
    if (line) errors[`${line.id}.quantity`] ??= "Escribe la cantidad.";
    else if (field === "lines") errors.lines ??= "Escribe cuánto devuelves de un producto.";
    // The base is not on the screen: it is the total that is wrong.
    else if (field === "base") errors.total ??= MESSAGES.total ?? "";
    else errors[field] ??= MESSAGES[field] ?? "Revisa este dato.";
  }
  if (!values.series.trim() && purchase.documentType !== "other") errors.series ??= MESSAGES.series ?? "";
  for (const { line, quantity } of returning) {
    const left = remainingOf(line);
    if (isNumber(quantity) && decimal(quantity).gt(decimal(left))) errors[`${line.id}.quantity`] = `Quedan ${left}.`;
  }
  const after = (field: "issueDate" | "returnedDate", first: string | null, message: string) => {
    if (errors[field] || !values[field]) return;
    if (values[field] > today) errors[field] = "No puede ser futura.";
    else if (first && values[field] < first) errors[field] = message;
  };
  after("issueDate", purchase.issueDate, "No puede ser anterior a la compra.");
  after("returnedDate", purchase.receivedDate, "No puede ser anterior al ingreso.");
  for (const field of ["total", "igv"] as const) {
    if (!isRead(values[field])) errors[field] = MESSAGES[field] ?? "";
    if (errors[field] || !values[field]) continue;
    const difference = decimal(values[field]).minus(decimal(calculated[field])).abs();
    if (difference.gt(decimal(IGV_TOLERANCE))) {
      errors[field] = `No coincide con el calculado, ${calculated[field]}. Revisa las cantidades.`;
    }
  }
  return { request: (Object.keys(errors).length === 0 && parsed.data) || null, errors };
}
