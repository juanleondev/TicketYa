import type { AttentionDocument } from "@ticketya/erp-api/schemas/sunat-attention";

interface Explanation {
  /** What is wrong, as we would say it to the owner of a store. */
  problem: string;
  /** What to correct before issuing again. */
  fix: string;
  /** Where: the customer of the document has a link of its own. */
  where?: "customer" | "products";
}

const docType: Explanation = {
  problem: "El tipo de documento del cliente no sirve para este comprobante.",
  fix: "Revisa si es RUC, DNI, carné de extranjería o pasaporte, y corrígelo en el cliente.",
  where: "customer",
};
const docNumber: Explanation = {
  problem: "El número de documento del cliente no tiene el formato correcto.",
  fix: "Revísalo con el cliente y corrígelo.",
  where: "customer",
};
const customerName: Explanation = {
  problem: "Falta el nombre o la razón social del cliente, o tiene caracteres que SUNAT no acepta.",
  fix: "Escríbelo como figura en su RUC o su DNI.",
  where: "customer",
};
const outOfDate: Explanation = {
  problem: "Se envió fuera del plazo que da SUNAT.",
  fix: "Consulta con tu contador con qué fecha emitir el nuevo.",
};
const lineTax: Explanation = {
  problem: "Una línea no tiene bien puesto su impuesto.",
  fix: "Revisa si cada producto está gravado, exonerado o inafecto.",
  where: "products",
};

/**
 * The common ones, by SUNAT's code. The texts of the codes come from two copies of its list, which
 * agree: see "Sending, errors and timeouts" in docs/erp/einvoicing.md. Any other shows only what SUNAT said.
 */
const EXPLANATIONS: Record<string, Explanation> = {
  "2015": docType,
  "2016": docType,
  "2800": docType,
  "2017": {
    problem: "Una factura necesita el RUC del cliente, y este no tiene uno válido.",
    fix: "Corrige su RUC. Si no tiene, emítele una boleta.",
    where: "customer",
  },
  "2014": docNumber,
  "2802": docNumber,
  "2801": {
    problem: "El DNI del cliente está mal escrito.",
    fix: "Un DNI tiene 8 números. Revísalo con el cliente y corrígelo.",
    where: "customer",
  },
  "2021": customerName,
  "2022": customerName,
  "2108": outOfDate,
  "2329": outOfDate,
  "2638": lineTax,
  "2992": lineTax,
  "3100": lineTax,
  "3105": lineTax,
};

/** Null when none of them is a common one. */
export function explainIssues(issues: AttentionDocument["issues"]): Explanation | null {
  const known = issues.find(({ code }) => Object.hasOwn(EXPLANATIONS, code));
  return (known && EXPLANATIONS[known.code]) ?? null;
}
