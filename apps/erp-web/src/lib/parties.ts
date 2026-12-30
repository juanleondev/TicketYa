import type { Party } from "@ticketya/erp-api/schemas/parties";
import { findDistrict, formatDistrict } from "@ticketya/shared/ubigeo";

export type PartyKind = "customer" | "supplier";

/** One business can be both: the same row, seen from two sections of the menu. */
export const PARTY_KINDS = {
  customer: { path: "/customers", plural: "Clientes", one: "cliente" },
  supplier: { path: "/suppliers", plural: "Proveedores", one: "proveedor" },
} as const;

export const DOC_TYPES: Record<Party["docType"], string> = {
  ruc: "RUC",
  dni: "DNI",
  ce: "Carné de extranjería",
  passport: "Pasaporte",
};

export const CURRENCIES: Record<Party["supplierCurrency"], string> = { PEN: "Soles", USD: "Dólares" };

export const formatDocument = ({ docType, docNumber }: Pick<Party, "docType" | "docNumber">) =>
  `${DOC_TYPES[docType]} ${docNumber}`;

const soles = new Intl.NumberFormat("es-PE", { style: "currency", currency: "PEN" });

/** Soles kept as text by the API: `"5000.00"`. */
export const formatSoles = (amount: string) => soles.format(amount as Intl.StringNumericLiteral);

export function formatCredit({ paymentTermDays, creditLimit }: Pick<Party, "paymentTermDays" | "creditLimit">) {
  const term = paymentTermDays === 0 ? null : paymentTermDays === 1 ? "1 día" : `${paymentTermDays} días`;
  const limit = Number(creditLimit) === 0 ? null : `hasta ${formatSoles(creditLimit)}`;
  return [term, limit].filter(Boolean).join(", ") || "Solo al contado";
}

/** The address with its district. A code we do not know is shown as it is. */
export function formatAddress({ address, ubigeo }: { address: string | null; ubigeo: string | null }): string | null {
  const district = ubigeo && findDistrict(ubigeo);
  return (
    [address, district ? formatDistrict(district) : ubigeo && `ubigeo ${ubigeo}`].filter(Boolean).join(" · ") || null
  );
}

type TaxData = Pick<Party, "taxStatus" | "taxCondition">;

/** `ACTIVO, HABIDO`, as SUNAT answered. Null when it was never asked. */
export const formatTaxStatus = ({ taxStatus, taxCondition }: TaxData) =>
  [taxStatus, taxCondition].filter(Boolean).join(", ") || null;

/** SUNAT says that the RUC is closed, suspended, or that its address could not be verified. */
export const hasTaxProblem = ({ taxStatus, taxCondition }: TaxData) =>
  (taxStatus !== null && taxStatus.toUpperCase() !== "ACTIVO") ||
  (taxCondition !== null && taxCondition.toUpperCase() !== "HABIDO");
