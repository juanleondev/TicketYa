import { decimal, sum, toAmount, toUnitPrice } from "@ticketya/erp-db/decimal";
import type { SalesDocumentLine } from "../schemas/sales-documents";
import { splitIgv, withoutIgv } from "./igv";

// The web app uses it too, to show the totals before issuing: nothing here may need the Worker.

export interface LineAmounts extends Pick<SalesDocumentLine, "igvType" | "value" | "igv" | "total"> {
  /** Price without IGV. */
  unitValue: string;
}

/** What a line costs, with IGV. */
export const lineTotal = ({ quantity, unitPrice }: Pick<SalesDocumentLine, "quantity" | "unitPrice">) =>
  toAmount(decimal(quantity).times(decimal(unitPrice)));

/** The amounts of each line. Prices have IGV; those of exempt and unaffected products have none in them. */
export function priceLines(
  lines: Pick<SalesDocumentLine, "igvType" | "quantity" | "unitPrice">[],
  percentage: string,
): LineAmounts[] {
  const totals = lines.map(lineTotal);
  const taxed = totals.filter((_, index) => lines[index]?.igvType === "taxed");
  const split = splitIgv(taxed, percentage).values();
  return lines.map(({ igvType, unitPrice }, index) => {
    const total = totals[index] as string;
    const unitValue = igvType === "taxed" ? toUnitPrice(withoutIgv(unitPrice, percentage)) : unitPrice;
    const { value, igv } = igvType === "taxed" ? (split.next().value ?? {}) : { value: total, igv: "0.00" };
    if (!value || !igv) throw new Error("A taxed line was not split");
    return { igvType, unitValue, value, igv, total };
  });
}

/** Nothing is left of it without IGV, so no document can have it. */
export const isTooSmall = ({ value, unitValue }: LineAmounts) => decimal(value).eq("0") || decimal(unitValue).eq("0");

export function totalsOf(lines: LineAmounts[]) {
  const valueIn = (type: LineAmounts["igvType"]) =>
    toAmount(sum(lines.filter(({ igvType }) => igvType === type).map(({ value }) => value)));
  return {
    taxed: valueIn("taxed"),
    exempt: valueIn("exempt"),
    unaffected: valueIn("unaffected"),
    igv: toAmount(sum(lines.map(({ igv }) => igv))),
    total: toAmount(sum(lines.map(({ total }) => total))),
  };
}
