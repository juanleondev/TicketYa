import type { CartCustomer, CustomerDocType } from "./cart";

export const CUSTOMER_DOC_TYPES: ReadonlyArray<{ value: CustomerDocType; label: string }> = [
  { value: "dni", label: "DNI" },
  { value: "ruc", label: "RUC" },
  { value: "ce", label: "CE" },
  { value: "passport", label: "Pasaporte" },
];

export function customerDocLabel(docType: CustomerDocType | null | undefined): string {
  return CUSTOMER_DOC_TYPES.find((type) => type.value === docType)?.label ?? "Doc.";
}

/** Spanish validation error for the optional customer, or null when it can be used. */
export function validateCustomer(customer: CartCustomer): string | null {
  const docNumber = customer.docNumber.trim();
  const name = customer.name.trim();
  if (name.length > 200) return "El nombre es demasiado largo.";
  if (docNumber === "") return null;
  switch (customer.docType) {
    case "dni":
      return /^\d{8}$/.test(docNumber) ? null : "El DNI debe tener 8 dígitos.";
    case "ruc":
      return /^\d{11}$/.test(docNumber) ? null : "El RUC debe tener 11 dígitos.";
    case "ce":
    case "passport":
      return /^[A-Za-z0-9-]{4,20}$/.test(docNumber) ? null : "El número de documento no es válido.";
    default:
      return "Elige el tipo de documento.";
  }
}
