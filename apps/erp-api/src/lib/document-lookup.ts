import { z } from "zod";
import type { FoundDocument, LookupPartyRequest } from "../schemas/parties";
import type { Bindings } from "../types";

/**
 * Service that knows the name and address behind a RUC or DNI. Answers null when the number does
 * not exist, and throws when it cannot tell. Never log the number or the answer: personal data.
 */
export type DocumentLookup = (document: LookupPartyRequest) => Promise<FoundDocument | null>;

const TIMEOUT_MS = 5_000;

/** The service sends "-" or "" for what it does not have. */
const text = z
  .string()
  .nullish()
  .transform((value) => (value && /[\p{L}\p{N}]/u.test(value) ? value.trim() : null));

const rucSchema = z.object({
  razon_social: z.string().trim().min(1),
  direccion: text,
  distrito: text,
  provincia: text,
  departamento: text,
  ubigeo: text,
  estado: text,
  condicion: text,
});
const dniSchema = z.object({ full_name: z.string().trim().min(1) });

/** https://decolecta.gitbook.io/docs. Compared with others in docs/erp/lookups.md. */
export function decolectaLookup(token: string, send: typeof fetch = fetch): DocumentLookup {
  return async ({ docType, docNumber }) => {
    const path = docType === "ruc" ? "sunat/ruc" : "reniec/dni";
    const response = await send(`https://api.decolecta.com/v1/${path}?numero=${docNumber}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // The number already passed our own check, so "invalid" means that it was never issued.
    if (response.status === 404 || response.status === 422) return null;
    if (!response.ok) throw new Error(`status ${response.status}`);
    const body = await response.json();
    if (docType === "dni") {
      const name = dniSchema.parse(body).full_name;
      return { name, address: null, ubigeo: null, taxStatus: null, taxCondition: null, taxCheckedAt: null };
    }
    const found = rucSchema.parse(body);
    const place = [found.distrito, found.provincia, found.departamento].filter(Boolean).join(" - ");
    return {
      name: found.razon_social,
      address: found.direccion && [found.direccion, place].filter(Boolean).join(", "),
      ubigeo: found.ubigeo && /^\d{6}$/.test(found.ubigeo) ? found.ubigeo : null,
      taxStatus: found.estado,
      taxCondition: found.condicion,
      taxCheckedAt: new Date().toISOString(),
    };
  };
}

/** Invented answers for development and tests, chosen by the last digits before the check digit. */
export const fakeLookup: DocumentLookup = async ({ docType, docNumber }) => {
  const ending = docType === "ruc" ? docNumber.slice(7, 10) : docNumber.slice(5);
  if (ending === "404") return null;
  if (ending === "500") throw new Error("status 500");
  if (docType === "dni") {
    const name = `PERSONA DE PRUEBA ${ending}`;
    return { name, address: null, ubigeo: null, taxStatus: null, taxCondition: null, taxCheckedAt: null };
  }
  return {
    name: `EMPRESA DE PRUEBA ${ending} S.A.C.`,
    address: "AV. EJEMPLO 123, LIMA - LIMA - LIMA",
    ubigeo: "150101",
    taxStatus: ending === "300" ? "BAJA DE OFICIO" : "ACTIVO",
    taxCondition: ending === "300" ? "NO HABIDO" : "HABIDO",
    taxCheckedAt: new Date().toISOString(),
  };
};

/** The one place that chooses the service. Without a token there is none, and users type the data. */
export function createDocumentLookup(env: Bindings): DocumentLookup | null {
  if (env.ERP_LOOKUP_TOKEN) return decolectaLookup(env.ERP_LOOKUP_TOKEN);
  return env.ERP_ENV === "development" ? fakeLookup : null;
}
