import type { Party } from "@ticketya/erp-api/schemas/parties";
import type { Role } from "@ticketya/erp-api/session";
import { findDistrict, formatDistrict } from "@ticketya/shared/ubigeo";

export type PartyKind = "customer" | "supplier";

/** One business can be both: the same row, seen from two sections of the menu. */
export const PARTY_KINDS = {
  customer: { path: "/customers", plural: "Clientes", one: "cliente", description: "Tus clientes, con su RUC o DNI." },
  supplier: {
    path: "/suppliers",
    plural: "Proveedores",
    one: "proveedor",
    description: "Las empresas a las que les compras.",
  },
} as const;

/** As in the API: everyone registers customers, but these decide how much they may owe. */
export const canSetCredit = (roles: readonly Role[]) => roles.some((role) => role === "owner" || role === "accountant");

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

/** Both are needed to sell on credit: 0 days is cash, and a limit of 0 is no credit. */
export function formatCredit({ paymentTermDays, creditLimit }: Pick<Party, "paymentTermDays" | "creditLimit">) {
  const limited = Number(creditLimit) > 0;
  if (paymentTermDays === 0) return limited ? "Al contado: faltan los días de crédito" : "Al contado";
  if (!limited) return "Al contado: falta el límite de crédito";
  return `${paymentTermDays === 1 ? "1 día" : `${paymentTermDays} días`}, hasta ${formatSoles(creditLimit)}`;
}

/** Only what decides if two texts say the same. */
const words = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** The address with its district. A code we do not know is shown as it is. */
export function formatAddress({ address, ubigeo }: { address: string | null; ubigeo: string | null }): string | null {
  const district = ubigeo ? findDistrict(ubigeo) : undefined;
  const place = district ? formatDistrict(district) : ubigeo && `ubigeo ${ubigeo}`;
  // SUNAT's addresses already end with it: "AV. UNO 1, MIRAFLORES - LIMA - LIMA".
  if (address && place && words(address).endsWith(words(place))) return address;
  return [address, place].filter(Boolean).join(" · ") || null;
}

type TaxData = Pick<Party, "taxStatus" | "taxCondition">;

/** `ACTIVO, HABIDO`, as SUNAT answered. Null when it was never asked. */
export const formatTaxStatus = ({ taxStatus, taxCondition }: TaxData) =>
  [taxStatus, taxCondition].filter(Boolean).join(", ") || null;

/** SUNAT says that the RUC is closed, suspended, or that its address could not be verified. */
export const hasTaxProblem = ({ taxStatus, taxCondition }: TaxData) =>
  (taxStatus !== null && taxStatus.toUpperCase() !== "ACTIVO") ||
  (taxCondition !== null && taxCondition.toUpperCase() !== "HABIDO");
