/** Facturas, boletas, credit notes and voids in SUNAT's XML (UBL 2.1; notices still use 2.0). */
import { decimal, sum, toAmount } from "@ticketya/erp-db/decimal";
import { amountInWords } from "../../lib/amount-in-words";
import type { Customer, IssueLine, IssueRequest, Issuer, VoidRequest } from "../request";
import { type Child, el, namespaces, text } from "./xml";

/** Id of the signature inside the document. */
export const SIGNATURE_ID = "SignatureERP";
/** Where the signature goes. Every document has it once, empty until it is signed. */
export const SIGNATURE_SLOT = "<ext:ExtensionContent></ext:ExtensionContent>";

const UBL = "urn:oasis:names:specification:ubl:schema:xsd";
const SUNAT = "urn:sunat:names:specification:ubl:peru:schema:xsd";
const SHARED = {
  cac: `${UBL}:CommonAggregateComponents-2`,
  cbc: `${UBL}:CommonBasicComponents-2`,
  ds: "http://www.w3.org/2000/09/xmldsig#",
  ext: `${UBL}:CommonExtensionComponents-2`,
};
export const NAMESPACES = {
  Invoice: { "": `${UBL}:Invoice-2`, ...SHARED },
  CreditNote: { "": `${UBL}:CreditNote-2`, ...SHARED },
  DespatchAdvice: { "": `${UBL}:DespatchAdvice-2`, ...SHARED },
  VoidedDocuments: { "": `${SUNAT}:VoidedDocuments-1`, ...SHARED, sac: `${SUNAT}:SunatAggregateComponents-1` },
  SummaryDocuments: { "": `${SUNAT}:SummaryDocuments-1`, ...SHARED, sac: `${SUNAT}:SunatAggregateComponents-1` },
};
type Root = keyof typeof NAMESPACES;

/** An unsigned document, in canonical form and without the XML declaration. */
export type Unsigned = { fileName: string; root: Root; xml: string };

/** SUNAT's catalog 01. */
export const TYPE_CODES = { factura: "01", boleta: "03", credit_note: "07" } as const;
/** Catalog 06. */
export const ID_CODES = { ruc: "6", dni: "1", ce: "4", passport: "7" } as const;
/** Catalogs 05 and 07. `free` is the gift of goods that is not taxed ("bonificación", 31). */
const TREATMENTS = {
  taxed: { affectation: "10", id: "1000", name: "IGV", code: "VAT" },
  exempt: { affectation: "20", id: "9997", name: "EXO", code: "VAT" },
  unaffected: { affectation: "30", id: "9998", name: "INA", code: "FRE" },
  free: { affectation: "31", id: "9996", name: "GRA", code: "FRE" },
} as const;
type Treatment = keyof typeof TREATMENTS;

export const document = (root: Root, ...children: Child[]) =>
  `<${root}${namespaces(NAMESPACES[root])}>${el(
    "ext:UBLExtensions",
    el("ext:UBLExtension", SIGNATURE_SLOT),
  )}${children.filter((child) => typeof child === "string").join("")}</${root}>`;

/** SUNAT's code for a customer without an identity document. */
const customerId = (customer: Customer | null) =>
  customer ? { type: ID_CODES[customer.idType], number: customer.idNumber } : { type: "0", number: "-" };

export const signature = (issuer: Issuer) =>
  el(
    "cac:Signature",
    text("cbc:ID", SIGNATURE_ID),
    el(
      "cac:SignatoryParty",
      el("cac:PartyIdentification", text("cbc:ID", issuer.ruc)),
      el("cac:PartyName", text("cbc:Name", issuer.legalName)),
    ),
    el("cac:DigitalSignatureAttachment", el("cac:ExternalReference", text("cbc:URI", `#${SIGNATURE_ID}`))),
  );

export const addressLine = (address: string | null) => address && el("cac:AddressLine", text("cbc:Line", address));
const country = el("cac:Country", text("cbc:IdentificationCode", "PE"));

const supplier = (issuer: Issuer) =>
  el(
    "cac:AccountingSupplierParty",
    el(
      "cac:Party",
      el("cac:PartyIdentification", text("cbc:ID", issuer.ruc, { schemeID: ID_CODES.ruc })),
      issuer.tradeName && el("cac:PartyName", text("cbc:Name", issuer.tradeName)),
      el(
        "cac:PartyLegalEntity",
        text("cbc:RegistrationName", issuer.legalName),
        el(
          "cac:RegistrationAddress",
          issuer.ubigeo && text("cbc:ID", issuer.ubigeo),
          text("cbc:AddressTypeCode", issuer.establishmentCode),
          addressLine(issuer.address),
          country,
        ),
      ),
    ),
  );

function customerParty(customer: Customer | null): string {
  const { type, number } = customerId(customer);
  return el(
    "cac:AccountingCustomerParty",
    el(
      "cac:Party",
      el("cac:PartyIdentification", text("cbc:ID", number, { schemeID: type })),
      el(
        "cac:PartyLegalEntity",
        text("cbc:RegistrationName", customer?.name ?? "CLIENTES VARIOS"),
        customer?.address && el("cac:RegistrationAddress", addressLine(customer.address), country),
      ),
    ),
  );
}

const taxScheme = (treatment: Treatment) => {
  const { id, name, code } = TREATMENTS[treatment];
  return el("cac:TaxScheme", text("cbc:ID", id), text("cbc:Name", name), text("cbc:TaxTypeCode", code));
};

/** `1.5000000` → `1.5`. */
export const trimmed = (value: string) => decimal(value).toFixed();

function documentLines(request: IssueRequest): string {
  const money = { currencyID: request.currency };
  const [line, quantity] =
    request.type === "credit_note"
      ? ["cac:CreditNoteLine", "cbc:CreditedQuantity"]
      : ["cac:InvoiceLine", "cbc:InvoicedQuantity"];

  const discount = (item: IssueLine) => {
    if (decimal(item.discount).eq("0")) return null;
    const base = sum([item.value, item.discount]);
    const factor = decimal(item.discount).div(base).toFixed(5);
    // SUNAT compares it with the amount. It is optional, and 5 decimals are not enough for large lines.
    const exact = base.times(decimal(factor)).minus(decimal(item.discount)).abs().lt("0.5");
    return el(
      "cac:AllowanceCharge",
      text("cbc:ChargeIndicator", "false"),
      // Catalog 53: a discount that lowers what is taxed.
      text("cbc:AllowanceChargeReasonCode", "00"),
      exact && text("cbc:MultiplierFactorNumeric", factor),
      text("cbc:Amount", item.discount, money),
      text("cbc:BaseAmount", toAmount(base), money),
    );
  };

  return request.lines
    .map((item, index) => {
      const free = item.igvTreatment === "free";
      return el(
        line,
        text("cbc:ID", String(index + 1)),
        text(quantity, trimmed(item.quantity), { unitCode: item.unit }),
        text("cbc:LineExtensionAmount", item.value, money),
        el(
          "cac:PricingReference",
          el(
            "cac:AlternativeConditionPrice",
            text("cbc:PriceAmount", trimmed(item.unitPrice), money),
            // Catalog 16: price with IGV, or reference value of what is given away.
            text("cbc:PriceTypeCode", free ? "02" : "01"),
          ),
        ),
        // A credit note returns what was charged: its lines are already net.
        request.type !== "credit_note" && discount(item),
        el(
          "cac:TaxTotal",
          text("cbc:TaxAmount", item.igv, money),
          el(
            "cac:TaxSubtotal",
            text("cbc:TaxableAmount", item.value, money),
            text("cbc:TaxAmount", item.igv, money),
            el(
              "cac:TaxCategory",
              text("cbc:Percent", item.igvTreatment === "taxed" ? trimmed(request.igvPercentage) : "0"),
              text("cbc:TaxExemptionReasonCode", TREATMENTS[item.igvTreatment].affectation),
              taxScheme(item.igvTreatment),
            ),
          ),
        ),
        el(
          "cac:Item",
          text("cbc:Description", item.description),
          item.code && el("cac:SellersItemIdentification", text("cbc:ID", item.code)),
          item.sunatCode && el("cac:CommodityClassification", text("cbc:ItemClassificationCode", item.sunatCode)),
        ),
        el("cac:Price", text("cbc:PriceAmount", free ? "0" : unitValue(request, item), money)),
      );
    })
    .join("");
}

/** What one unit costs in the XML. In a credit note, after the discount. */
const unitValue = (request: IssueRequest, item: IssueLine) =>
  request.type === "credit_note" && !decimal(item.discount).eq("0")
    ? decimal(decimal(item.value).div(decimal(item.quantity)).toFixed(10)).toFixed()
    : trimmed(item.unitValue);

function taxTotal({ totals, lines, currency }: IssueRequest): string {
  const money = { currencyID: currency };
  const present = (Object.keys(TREATMENTS) as Treatment[]).filter((treatment) =>
    lines.some((line) => line.igvTreatment === treatment),
  );
  return el(
    "cac:TaxTotal",
    text("cbc:TaxAmount", totals.igv, money),
    ...present.map((treatment) =>
      el(
        "cac:TaxSubtotal",
        text("cbc:TaxableAmount", totals[treatment], money),
        text("cbc:TaxAmount", treatment === "taxed" ? totals.igv : "0.00", money),
        el("cac:TaxCategory", taxScheme(treatment)),
      ),
    ),
  );
}

function payment(request: Extract<IssueRequest, { type: "factura" }>): string {
  const money = { currencyID: request.currency };
  const terms = (kind: string, ...children: Child[]) =>
    el("cac:PaymentTerms", text("cbc:ID", "FormaPago"), text("cbc:PaymentMeansID", kind), ...children);
  if (request.payment.kind === "cash") return terms("Contado");
  const { instalments } = request.payment;
  return [
    terms("Credito", text("cbc:Amount", toAmount(sum(instalments.map(({ amount }) => amount))), money)),
    ...instalments.map(({ amount, dueDate }, index) =>
      terms(
        `Cuota${String(index + 1).padStart(3, "0")}`,
        text("cbc:Amount", amount, money),
        text("cbc:PaymentDueDate", dueDate),
      ),
    ),
  ].join("");
}

function detraction(request: Extract<IssueRequest, { type: "factura" }>): Child {
  if (!request.detraction) return null;
  const { goodsCode, percentage, amount, bankAccount } = request.detraction;
  return [
    el(
      "cac:PaymentMeans",
      text("cbc:ID", "Detraccion"),
      // Catalog 59: deposit in an account.
      text("cbc:PaymentMeansCode", "001"),
      el("cac:PayeeFinancialAccount", text("cbc:ID", bankAccount)),
    ),
    el(
      "cac:PaymentTerms",
      text("cbc:ID", "Detraccion"),
      text("cbc:PaymentMeansID", goodsCode),
      text("cbc:PaymentPercent", trimmed(percentage)),
      text("cbc:Amount", amount, { currencyID: "PEN" }),
    ),
  ].join("");
}

/** The XML of a request that `issueRequestSchema` already checked. */
export function buildDocument(request: IssueRequest): Unsigned {
  const { issuer, totals, currency } = request;
  const money = { currencyID: currency };
  const isNote = request.type === "credit_note";
  const hasDetraction = request.type === "factura" && request.detraction !== null;
  const note = (code: string, value: string) => text("cbc:Note", value, { languageLocaleID: code });
  const affected = isNote ? `${request.affected.series}-${request.affected.number}` : "";

  const xml = document(
    isNote ? "CreditNote" : "Invoice",
    text("cbc:UBLVersionID", "2.1"),
    text("cbc:CustomizationID", "2.0"),
    text("cbc:ID", `${request.series}-${request.number}`),
    text("cbc:IssueDate", request.issueDate),
    text("cbc:IssueTime", request.issueTime),
    // Catalog 51: sale within the country, with or without detraction.
    !isNote && text("cbc:InvoiceTypeCode", TYPE_CODES[request.type], { listID: hasDetraction ? "1001" : "0101" }),
    // Catalog 52.
    note("1000", amountInWords(totals.total, currency)),
    // Only when nothing in the document is charged.
    request.lines.every((line) => line.igvTreatment === "free") &&
      note("1002", "TRANSFERENCIA GRATUITA DE UN BIEN Y/O SERVICIO PRESTADO GRATUITAMENTE"),
    hasDetraction && note("2006", "Operación sujeta al Sistema de Pago de Obligaciones Tributarias"),
    text("cbc:DocumentCurrencyCode", currency),
    isNote &&
      el(
        "cac:DiscrepancyResponse",
        text("cbc:ReferenceID", affected),
        text("cbc:ResponseCode", request.reasonCode),
        text("cbc:Description", request.reason),
      ),
    isNote &&
      el(
        "cac:BillingReference",
        el(
          "cac:InvoiceDocumentReference",
          text("cbc:ID", affected),
          text("cbc:DocumentTypeCode", TYPE_CODES[request.affected.type]),
        ),
      ),
    ...request.guides.map((guide) =>
      el("cac:DespatchDocumentReference", text("cbc:ID", guide), text("cbc:DocumentTypeCode", "09")),
    ),
    signature(issuer),
    supplier(issuer),
    customerParty(request.customer),
    // SUNAT wants the way of payment only in facturas.
    request.type === "factura" && detraction(request),
    request.type === "factura" && payment(request),
    taxTotal(request),
    el(
      "cac:LegalMonetaryTotal",
      text("cbc:LineExtensionAmount", toAmount(sum([totals.taxed, totals.exempt, totals.unaffected])), money),
      !isNote && text("cbc:TaxInclusiveAmount", totals.total, money),
      text("cbc:PayableAmount", totals.total, money),
    ),
    documentLines(request),
  );
  return {
    fileName: `${issuer.ruc}-${TYPE_CODES[request.type]}-${request.series}-${request.number}`,
    root: isNote ? "CreditNote" : "Invoice",
    xml,
  };
}

/** Facturas are voided with a "comunicación de baja" (RA); boletas, in a daily summary (RC). */
export function buildVoid(request: VoidRequest): Unsigned {
  const { issuer } = request;
  const [root, code, version]: [Root, string, string] =
    request.type === "factura" ? ["VoidedDocuments", "RA", "1.0"] : ["SummaryDocuments", "RC", "1.1"];
  const id = `${code}-${request.noticeDate.replaceAll("-", "")}-${request.sequence}`;

  const xml = document(
    root,
    text("cbc:UBLVersionID", "2.0"),
    text("cbc:CustomizationID", version),
    text("cbc:ID", id),
    text("cbc:ReferenceDate", request.documentsDate),
    text("cbc:IssueDate", request.noticeDate),
    signature(issuer),
    el(
      "cac:AccountingSupplierParty",
      text("cbc:CustomerAssignedAccountID", issuer.ruc),
      text("cbc:AdditionalAccountID", ID_CODES.ruc),
      el("cac:Party", el("cac:PartyLegalEntity", text("cbc:RegistrationName", issuer.legalName))),
    ),
    ...(request.type === "factura"
      ? request.documents.map((item, index) =>
          el(
            "sac:VoidedDocumentsLine",
            text("cbc:LineID", String(index + 1)),
            text("cbc:DocumentTypeCode", TYPE_CODES.factura),
            text("sac:DocumentSerialID", item.series),
            text("sac:DocumentNumberID", String(item.number)),
            text("sac:VoidReasonDescription", item.reason),
          ),
        )
      : request.documents.map((item, index) => summaryLine(item, request.currency, index))),
  );
  return { fileName: `${issuer.ruc}-${id}`, root, xml };
}

type VoidedBoleta = Extract<VoidRequest, { type: "boleta" }>["documents"][number];

function summaryLine(boleta: VoidedBoleta, currency: string, index: number): string {
  const { series, number, customer, igvPercentage, totals } = boleta;
  const money = { currencyID: currency };
  // Here SUNAT's guide writes a hyphen as the type of a customer who gave no document.
  const id = customer ? customerId(customer) : { type: "-", number: "-" };
  // Catalog 11, without its 05: SUNAT refuses here what was given away (2256).
  const paid = (code: string, value: string) =>
    !decimal(value).eq("0") &&
    el("sac:BillingPayment", text("cbc:PaidAmount", value, money), text("cbc:InstructionID", code));
  return el(
    "sac:SummaryDocumentsLine",
    text("cbc:LineID", String(index + 1)),
    text("cbc:DocumentTypeCode", TYPE_CODES.boleta),
    text("cbc:ID", `${series}-${number}`),
    el(
      "cac:AccountingCustomerParty",
      text("cbc:CustomerAssignedAccountID", id.number),
      text("cbc:AdditionalAccountID", id.type),
    ),
    // Catalog 19: 3 is void.
    el("cac:Status", text("cbc:ConditionCode", "3")),
    text("sac:TotalAmount", totals.total, money),
    paid("01", totals.taxed),
    paid("02", totals.exempt),
    paid("03", totals.unaffected),
    el(
      "cac:TaxTotal",
      text("cbc:TaxAmount", totals.igv, money),
      el(
        "cac:TaxSubtotal",
        text("cbc:TaxAmount", totals.igv, money),
        el("cac:TaxCategory", text("cbc:Percent", trimmed(igvPercentage)), taxScheme("taxed")),
      ),
    ),
  );
}
