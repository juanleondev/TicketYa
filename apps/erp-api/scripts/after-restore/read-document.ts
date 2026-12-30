import { createHash } from "node:crypto";
import { sum, toAmount } from "@ticketya/erp-db/decimal";
import { elements, textOf } from "../../src/einvoicing/sunat/read-xml";
import { ID_CODES } from "../../src/einvoicing/sunat/ubl";
import type { IGV_TYPES } from "../../src/schemas/products";

type IgvType = (typeof IGV_TYPES)[number];

/** A factura, boleta or credit note, as its XML says. Amounts as text. */
export interface TypedDocument {
  type: "factura" | "boleta" | "credit_note";
  issuerRuc: string;
  series: string;
  number: number;
  issuedAt: Date;
  currency: string;
  customer: { docType: keyof typeof ID_CODES; docNumber: string; name: string; address: string | null } | null;
  total: string;
  igv: string;
  /** Empty when it was paid at once, or in a boleta, which does not say. */
  instalments: { amount: string; dueDate: string }[];
  /** Despatch guides that it invoices. */
  guides: string[];
  /** Of a credit note. */
  credits: { document: string; reasonCode: string; reason: string } | null;
  lines: {
    code: string | null;
    description: string;
    unit: string;
    quantity: string;
    /** With IGV, for one unit and for the whole line. */
    unitPrice: string;
    total: string;
    igvType: IgvType;
  }[];
  fileName: string;
  hash: string;
}

const IGV_CODES: Record<string, IgvType> = { "10": "taxed", "20": "exempt", "30": "unaffected" };
const TYPES: Record<string, "factura" | "boleta"> = { "01": "factura", "03": "boleta" };

/** Without `knownHash`, checks that nobody changed the file. Throws with the name of what it lacks: a file that is not one of them, or that says something the ERP cannot issue. */
export function readDocument(file: string, knownHash?: string): TypedDocument {
  const hash = need(knownHash ?? textOf(file, "DigestValue"), "the digest of its signature");
  if (!knownHash && digestOf(file) !== hash) throw new Error("It is not as it was signed: get it from SUNAT's portal");
  // What signed it may bring elements with the same names.
  const xml = file.replace(/<(?:\w+:)?UBLExtensions[\s>][\s\S]*?<\/(?:\w+:)?UBLExtensions>/, "");
  const isNote = /<(?:\w+:)?CreditNote[\s>]/.test(xml);
  const type = isNote ? "credit_note" : TYPES[textOf(xml, "InvoiceTypeCode") ?? ""];
  if (!type) throw new Error("It is not a factura, a boleta or a credit note");
  const [lineName, quantityName] = isNote
    ? ["CreditNoteLine", "CreditedQuantity"]
    : ["InvoiceLine", "InvoicedQuantity"];

  const [, series, number] = /^([FB][0-9A-Z]{3})-0*(\d{1,8})$/.exec(need(textOf(xml, "ID"), "ID")) ?? [];
  if (!series || !number) throw new Error("Its number cannot be read");
  const [supplier = ""] = elements(xml, "AccountingSupplierParty");
  const [customer = ""] = elements(xml, "AccountingCustomerParty");
  const [totals = ""] = elements(xml, "LegalMonetaryTotal");
  const issuerRuc = need(textOf(supplier, "ID"), "the RUC of the issuer");
  const time = (textOf(xml, "IssueTime") ?? "12:00:00").slice(0, 8);
  // SUNAT's dates are of Lima, always UTC-5.
  const issuedAt = new Date(`${need(textOf(xml, "IssueDate"), "IssueDate")}T${time}-05:00`);
  if (Number.isNaN(issuedAt.getTime())) throw new Error("Its date cannot be read");

  // Without its lines, which have their own.
  const head = xml.replace(new RegExp(`<(?:\\w+:)?${lineName}[\\s>][\\s\\S]*</(?:\\w+:)?${lineName}>`), "");
  const instalments = elements(xml, "PaymentTerms")
    .filter((terms) => /^Cuota\d+$/.test(textOf(terms, "PaymentMeansID") ?? ""))
    .map((terms) => ({
      amount: need(textOf(terms, "Amount"), "the amount of an instalment"),
      dueDate: need(textOf(terms, "PaymentDueDate"), "the date of an instalment"),
    }));
  const [credited] = elements(xml, "DiscrepancyResponse");
  return {
    type,
    ...{ issuerRuc, series, number: Number(number), issuedAt, instalments, hash },
    currency: need(textOf(xml, "DocumentCurrencyCode"), "DocumentCurrencyCode"),
    customer: customerOf(customer),
    total: need(textOf(totals, "PayableAmount"), "PayableAmount"),
    igv: need(textOf(elements(head, "TaxTotal")[0] ?? "", "TaxAmount"), "its IGV"),
    guides: elements(xml, "DespatchDocumentReference").flatMap((reference) => textOf(reference, "ID") ?? []),
    credits:
      credited === undefined
        ? null
        : {
            document: need(textOf(credited, "ReferenceID"), "the document it credits"),
            reasonCode: need(textOf(credited, "ResponseCode"), "its reason"),
            reason: textOf(credited, "Description") ?? "",
          },
    lines: elements(xml, lineName as string).map((line) => {
      const affectation = textOf(line, "TaxExemptionReasonCode") ?? "";
      const igvType = IGV_CODES[affectation];
      if (!igvType) throw new Error(`The ERP does not issue lines with the IGV code "${affectation}"`);
      const [item = ""] = elements(line, "Item");
      const value = need(textOf(line, "LineExtensionAmount"), "the amount of a line");
      const igv = need(textOf(line, "TaxAmount"), "the IGV of a line");
      return {
        code: textOf(elements(item, "SellersItemIdentification")[0] ?? "", "ID"),
        description: need(textOf(item, "Description"), "the description of a line"),
        unit: attribute(line, quantityName as string, "unitCode") ?? "NIU",
        quantity: need(textOf(line, quantityName as string), "the quantity of a line"),
        unitPrice: need(textOf(elements(line, "PricingReference")[0] ?? "", "PriceAmount"), "the price of a line"),
        total: toAmount(sum([value, igv])),
        igvType,
      };
    }),
    fileName: `${issuerRuc}-${isNote ? "07" : type === "factura" ? "01" : "03"}-${series}-${Number(number)}`,
  };
}

/** What `sign` hashed: the document with its signature taken out. */
const digestOf = (file: string) =>
  createHash("sha1")
    .update(
      file
        .replace(/^[^<]*<\?xml[^>]*\?>\s*/, "")
        .replace(/<ds:Signature[\s>][\s\S]*?<\/ds:Signature>/, "")
        .trimEnd(),
    )
    .digest("base64");

function customerOf(party: string): TypedDocument["customer"] {
  const code = attribute(party, "ID", "schemeID");
  const docType = (Object.keys(ID_CODES) as (keyof typeof ID_CODES)[]).find((name) => ID_CODES[name] === code);
  if (!docType) return null;
  return {
    docType,
    docNumber: need(textOf(party, "ID"), "the document of the customer"),
    name: need(textOf(party, "RegistrationName"), "the name of the customer"),
    address: textOf(elements(party, "AddressLine")[0] ?? "", "Line"),
  };
}

function need(value: string | null, what: string): string {
  if (value === null) throw new Error(`It lacks ${what}`);
  return value;
}

/** Of the first element with that name. */
const attribute = (xml: string, name: string, key: string): string | null =>
  new RegExp(`<(?:\\w+:)?${name}\\s[^>]*?\\b${key}=["']([^"']*)["']`).exec(xml)?.[1] ?? null;
