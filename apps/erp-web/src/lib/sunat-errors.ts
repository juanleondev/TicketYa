import type { AttentionDocument } from "@ticketya/erp-api/schemas/sunat-attention";

interface Explanation {
  /** What is wrong, as we would say it to the owner of a store. */
  problem: string;
  /** What to do before issuing again. It must be possible in the ERP. */
  fix: string;
  /** Where. `new_customer`: the document of a customer with sales cannot change. */
  where?: "customer" | "new_customer";
}

const REGISTER_AGAIN = "Como el cliente ya tiene ventas, regístralo de nuevo con el documento correcto.";

const docType: Explanation = {
  problem: "El tipo de documento del cliente no sirve para este comprobante.",
  fix: REGISTER_AGAIN,
  where: "new_customer",
};
const docNumber: Explanation = {
  problem: "El número de documento del cliente no tiene el formato correcto.",
  fix: REGISTER_AGAIN,
  where: "new_customer",
};
const customerName: Explanation = {
  problem: "Falta el nombre o la razón social del cliente, o tiene caracteres que SUNAT no acepta.",
  fix: "Escríbelo como figura en su RUC o su DNI.",
  where: "customer",
};
const outOfDate: Explanation = {
  problem: "Se envió fuera del plazo que da SUNAT.",
  fix: "Uno nuevo saldrá con la fecha de hoy: confirma antes con tu contador.",
};
/** The taxes of a line are written by us, whatever its product is. */
const lineTax: Explanation = {
  problem: "Una línea salió sin su impuesto completo.",
  fix: "Es un error nuestro: avísanos antes de emitir otro.",
};

/**
 * The common ones, by SUNAT's code. The texts of the codes come from two copies of its list, which
 * agree: see "Sending, errors and timeouts" in docs/erp/einvoicing.md. Any other shows only what SUNAT said.
 */
const EXPLANATIONS: Record<string, Explanation> = {
  "2014": docNumber,
  "2015": docType,
  "2016": docType,
  "2017": {
    problem: "Una factura necesita el RUC del cliente, y este no tiene uno válido.",
    fix: `${REGISTER_AGAIN} Si no tiene RUC, le corresponde una boleta.`,
    where: "new_customer",
  },
  "2021": customerName,
  "2022": customerName,
  "2108": outOfDate,
  "2329": outOfDate,
  "2638": lineTax,
  "2800": docType,
  "2801": {
    problem: "El DNI del cliente está mal escrito: debe tener 8 números.",
    fix: REGISTER_AGAIN,
    where: "new_customer",
  },
  "2802": docNumber,
  "2992": lineTax,
  "3100": lineTax,
  "3105": lineTax,
};

type Refused = Pick<AttentionDocument, "type" | "status" | "customerId" | "issues">;

/** Why SUNAT refused it and how to fix it. Null when it is not a common one, or it would not make sense. */
export function explainRefusal({ type, status, customerId, issues }: Refused): Explanation | null {
  // In a conflict, the answer is about the document of someone else.
  if (status !== "rejected" && status !== "needs_fix") return null;
  const known = issues.find(({ code }) => Object.hasOwn(EXPLANATIONS, code));
  const explanation = known && EXPLANATIONS[known.code];
  if (!explanation) return null;
  // A credit note takes the customer from the document it corrects, so there is nobody to register again.
  const isNote = type === "factura_credit_note" || type === "boleta_credit_note";
  if (explanation.where && (isNote || !customerId)) return null;
  return known.code === "2017" && type !== "factura" ? docType : explanation;
}
