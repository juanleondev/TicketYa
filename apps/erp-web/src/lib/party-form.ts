import {
  type CreatePartyRequest,
  createPartyRequestSchema,
  type FoundDocument,
  type LookupPartyRequest,
  lookupPartyRequestSchema,
  type Party,
  type UpdatePartyRequest,
} from "@ticketya/erp-api/schemas/parties";
import { parseAmount } from "./amounts";
import { changesFrom } from "./forms";
import type { PartyKind } from "./parties";

type TaxData = Pick<Party, "taxStatus" | "taxCondition" | "taxCheckedAt">;

/** What the form holds: text as it was typed, valid or not. */
export interface PartyValues {
  docType: Party["docType"];
  docNumber: string;
  name: string;
  tradeName: string;
  address: string;
  ubigeo: string | null;
  contactName: string;
  contactPhone: string;
  contactEmail: string;
  isCustomer: boolean;
  sellerName: string;
  paymentTermDays: string;
  creditLimit: string;
  isSupplier: boolean;
  supplierCurrency: Party["supplierCurrency"];
  /** What the lookup said about the document in the form. */
  tax: TaxData | null;
}

export function valuesOf(party: Party | null, kind: PartyKind): PartyValues {
  return {
    docType: party?.docType ?? "ruc",
    docNumber: party?.docNumber ?? "",
    name: party?.name ?? "",
    tradeName: party?.tradeName ?? "",
    address: party?.address ?? "",
    ubigeo: party?.ubigeo ?? null,
    contactName: party?.contactName ?? "",
    contactPhone: party?.contactPhone ?? "",
    contactEmail: party?.contactEmail ?? "",
    isCustomer: party?.isCustomer ?? kind === "customer",
    sellerName: party?.sellerName ?? "",
    paymentTermDays: String(party?.paymentTermDays ?? 0),
    creditLimit: party?.creditLimit ?? "0.00",
    isSupplier: party?.isSupplier ?? kind === "supplier",
    supplierCurrency: party?.supplierCurrency ?? "PEN",
    tax: null,
  };
}

export const cleanNumber = (docNumber: string) => docNumber.replace(/[\s-]/g, "").toUpperCase();

export const sameDocument = (
  a: Pick<Party, "docType" | "docNumber">,
  b: Pick<Party, "docType" | "docNumber"> | null,
): boolean => a.docType === b?.docType && cleanNumber(a.docNumber) === b.docNumber;

/** The document to ask about, once it is complete and its check digit is right. */
export function documentToLookUp({ docType, docNumber }: PartyValues): LookupPartyRequest | null {
  return lookupPartyRequestSchema.safeParse({ docType, docNumber: cleanNumber(docNumber) }).data ?? null;
}

/** All the digits of a RUC, and they are not of a RUC: said while typing, before asking anyone. */
export const isWrongRuc = (values: PartyValues) =>
  values.docType === "ruc" && cleanNumber(values.docNumber).length >= 11 && !documentToLookUp(values);

type Place = Pick<PartyValues, "address" | "ubigeo">;
const placeOf = (from: { address: string | null; ubigeo: string | null }): Place => ({
  address: from.address ?? "",
  ubigeo: from.ubigeo,
});
const samePlace = (a: Place, b: Place) => a.address === b.address && a.ubigeo === b.ubigeo;
const NOWHERE: Place = { address: "", ubigeo: null };

/**
 * Fills in what is empty or came from a previous lookup, never what the user typed. The address and
 * its district go together: one from each side would be a place that does not exist.
 */
export function fillIn(values: PartyValues, before: FoundDocument | null, found: FoundDocument): PartyValues {
  const place = placeOf(values);
  const free = samePlace(place, NOWHERE) || (before !== null && samePlace(place, placeOf(before)));
  return {
    ...values,
    ...(free && placeOf(found)),
    name: !values.name || values.name === before?.name ? found.name : values.name,
    tax: taxOf(found),
  };
}

/**
 * With another document, what the lookup said about the previous one goes away. Back to the one of
 * the party being edited, what is missing is again what it had.
 */
export function changeDocument(
  values: PartyValues,
  document: Partial<Pick<PartyValues, "docType" | "docNumber">>,
  before: FoundDocument | null,
  opened: Party | null,
): PartyValues {
  const next = { ...values, ...document };
  if (sameDocument(next, { docType: values.docType, docNumber: cleanNumber(values.docNumber) })) return next;
  const cleared = before ? fillIn(next, before, NOTHING) : next;
  const back = opened && sameDocument(next, opened) ? fillIn(cleared, null, opened) : cleared;
  return { ...back, tax: null };
}
const NOTHING: FoundDocument = {
  name: "",
  address: null,
  ubigeo: null,
  taxStatus: null,
  taxCondition: null,
  taxCheckedAt: null,
};

/** Everything the lookup found, also over what was typed. */
export const takeFound = (values: PartyValues, found: FoundDocument): PartyValues => ({
  ...values,
  name: found.name,
  address: found.address ?? values.address,
  ubigeo: found.ubigeo ?? (found.address ? null : values.ubigeo),
  tax: taxOf(found),
});

/** The form has another name or place than the ones that were found. */
export const differs = (values: PartyValues, found: FoundDocument): boolean => {
  const taken = takeFound(values, found);
  return taken.name !== values.name || !samePlace(taken, values);
};

const taxOf = ({ taxStatus, taxCondition, taxCheckedAt }: FoundDocument): TaxData | null =>
  taxCheckedAt ? { taxStatus, taxCondition, taxCheckedAt } : null;

export type PartyErrors = Partial<Record<keyof PartyValues, string>>;

const MESSAGES: PartyErrors = {
  name: "Escribe el nombre o la razón social.",
  contactEmail: "Revisa el correo.",
  paymentTermDays: "Escribe los días, de 0 a 365.",
  creditLimit: "Escribe el monto así: 5000.50",
  isCustomer: "Marca si es cliente, proveedor o ambos.",
};
const DOC_MESSAGES: Record<Party["docType"], string> = {
  ruc: "Este RUC no existe: tiene 11 dígitos y el último depende de los demás.",
  dni: "El DNI tiene 8 dígitos.",
  ce: "Escribe de 4 a 12 letras o números.",
  passport: "Escribe de 4 a 12 letras o números.",
};

type Checked = { errors: PartyErrors; request: null } | { errors: null; request: CreatePartyRequest };

/** The request with everything in the form, or what is wrong with each field. */
export function check({ tax, ...values }: PartyValues, canSetCredit: boolean): Checked {
  const { paymentTermDays, creditLimit, ...rest } = values;
  const result = createPartyRequestSchema.safeParse({
    ...rest,
    docNumber: cleanNumber(values.docNumber),
    ...tax,
    ...(canSetCredit &&
      values.isCustomer && {
        paymentTermDays: /^\s*\d{1,3}\s*$/.test(paymentTermDays) ? Number(paymentTermDays) : null,
        creditLimit: parseAmount(creditLimit),
      }),
  });
  if (result.success) return { errors: null, request: result.data };
  const errors: PartyErrors = {};
  // Zod checks the document only once everything else is right: ask again about it alone.
  const document = { docType: values.docType, docNumber: cleanNumber(values.docNumber), name: "-", isCustomer: true };
  if (!createPartyRequestSchema.safeParse(document).success) errors.docNumber = DOC_MESSAGES[values.docType];
  for (const { path } of result.error.issues) {
    const field = path[0] as keyof PartyValues;
    errors[field] ??= MESSAGES[field] ?? "Revisa este dato.";
  }
  return { errors, request: null };
}

/** Only what changed since the form was opened, or null. */
export function changesOf(party: Party, request: CreatePartyRequest): UpdatePartyRequest | null {
  const { docType, docNumber, paymentTermDays, creditLimit, ...rest } = request;
  const credit = { paymentTermDays, creditLimit };
  if (sameDocument(request, party)) return changesFrom<object>(party, defined({ ...rest, ...credit }));
  // The API forgets the credit and the status in SUNAT with the document: what the form has, although
  // it is the same as before, is what must stay.
  const { taxStatus, taxCondition, taxCheckedAt } = request;
  return {
    ...changesFrom<object>(party, defined(rest)),
    ...defined({ ...credit, taxStatus, taxCondition, taxCheckedAt }),
    document: { docType, docNumber },
  };
}

const defined = <T extends object>(values: T) =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as Partial<T>;
