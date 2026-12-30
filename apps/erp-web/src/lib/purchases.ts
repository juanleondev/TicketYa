import { documentSearchSchema, type Purchase, type PurchaseSummary } from "@ticketya/erp-api/schemas/purchases";

export const DOCUMENT_TYPES: Record<PurchaseSummary["documentType"], string> = {
  factura: "Factura",
  boleta: "Boleta",
  other: "Otro documento",
};

export const STATUSES: Record<PurchaseSummary["status"], string> = {
  registered: "Registrada",
  draft: "Borrador",
  void: "Anulada",
};

export const IGV_LABELS: Record<NonNullable<Purchase["lines"][number]["igvType"]>, string> = {
  taxed: "Gravado",
  exempt: "Exonerado",
  unaffected: "Inafecto",
};

const money = {
  PEN: new Intl.NumberFormat("es-PE", { style: "currency", currency: "PEN" }),
  USD: new Intl.NumberFormat("es-PE", { style: "currency", currency: "USD", currencyDisplay: "code" }),
};

/** `S/ 1,500.50` or `US$ 1,500.50`, from the exact text of the API. */
export const formatMoney = (amount: string, currency: PurchaseSummary["currency"]) =>
  money[currency].format(amount as Intl.StringNumericLiteral).replace("USD", "US$");

/** `Factura F001-123`. A draft may have only a part of it. */
export function formatPurchase({
  documentType,
  series,
  number,
}: Pick<PurchaseSummary, "documentType" | "series" | "number">): string {
  const code = [series, number].filter(Boolean).join("-");
  return `${DOCUMENT_TYPES[documentType]} ${code || "sin número"}`;
}

export const formatTerm = (days: number) => (days === 0 ? "Al contado" : days === 1 ? "1 día" : `${days} días`);

/** Whether a document can be called like that. The API refuses to look for anything else. */
export const isDocumentText = (text: string) => documentSearchSchema.safeParse(text).success;
