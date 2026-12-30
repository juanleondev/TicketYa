/** The sender's despatch guide in SUNAT's XML (UBL 2.1, `DespatchAdvice`). */
import type { GuideRequest } from "../guide";
import type { Customer } from "../request";
import { addressLine, document, ID_CODES, signature, TYPE_CODES, trimmed, type Unsigned } from "./ubl";
import { type Child, el, text } from "./xml";

/** Catalog 01. */
const GUIDE_CODE = "09";
/** Catalog 20. */
const REASONS = {
  sale: { code: "01", description: "VENTA" },
  branch_transfer: { code: "04", description: "TRASLADO ENTRE ESTABLECIMIENTOS DE LA MISMA EMPRESA" },
  other: { code: "13", description: null },
} as const;
/** Catalog 61. */
const RELATED_NAMES = { factura: "Factura", boleta: "Boleta de Venta" } as const;

type Party = Pick<Customer, "idType" | "idNumber" | "name">;

const partyId = ({ idType, idNumber }: Pick<Party, "idType" | "idNumber">) =>
  el("cac:PartyIdentification", text("cbc:ID", idNumber, { schemeID: ID_CODES[idType] }));

const party = (name: string, who: Party) =>
  el(name, el("cac:Party", partyId(who), el("cac:PartyLegalEntity", text("cbc:RegistrationName", who.name))));

/** The XML of a request that `guideRequestSchema` already checked. */
export function buildGuide(request: GuideRequest): Unsigned {
  const { issuer, series, number, reason, grossWeight, transport } = request;
  const { code, description } = REASONS[reason.kind];
  const sender = { idType: "ruc", idNumber: issuer.ruc } as const;

  const place = (name: string, { ubigeo, address, establishmentCode }: GuideRequest["origin"]) =>
    el(
      name,
      text("cbc:ID", ubigeo),
      // Whose branch it is.
      establishmentCode && text("cbc:AddressTypeCode", establishmentCode, { listID: issuer.ruc }),
      addressLine(address),
    );

  const xml = document(
    "DespatchAdvice",
    text("cbc:UBLVersionID", "2.1"),
    text("cbc:CustomizationID", "2.0"),
    text("cbc:ID", `${series}-${number}`),
    text("cbc:IssueDate", request.issueDate),
    text("cbc:IssueTime", request.issueTime),
    text("cbc:DespatchAdviceTypeCode", GUIDE_CODE),
    request.note && text("cbc:Note", request.note),
    ...request.relatedDocuments.map((related) =>
      el(
        "cac:AdditionalDocumentReference",
        text("cbc:ID", `${related.series}-${related.number}`),
        text("cbc:DocumentTypeCode", TYPE_CODES[related.type]),
        text("cbc:DocumentType", RELATED_NAMES[related.type]),
        el("cac:IssuerParty", partyId(sender)),
      ),
    ),
    signature(issuer),
    party("cac:DespatchSupplierParty", { ...sender, name: issuer.legalName }),
    party("cac:DeliveryCustomerParty", request.recipient),
    el(
      "cac:Shipment",
      text("cbc:ID", "SUNAT_Envio"),
      text("cbc:HandlingCode", code),
      text("cbc:HandlingInstructions", reason.kind === "other" ? reason.description : (description ?? "")),
      text("cbc:GrossWeightMeasure", trimmed(grossWeight.value), { unitCode: grossWeight.unit }),
      text("cbc:TotalTransportHandlingUnitQuantity", String(request.packages)),
      transport.kind === "private_light" && text("cbc:SpecialInstructions", "SUNAT_Envio_IndicadorTrasladoVehiculoM1L"),
      stage(transport),
      el(
        "cac:Delivery",
        place("cac:DeliveryAddress", request.destination),
        el("cac:Despatch", place("cac:DespatchAddress", request.origin)),
      ),
      transport.kind === "private" &&
        el("cac:TransportHandlingUnit", el("cac:TransportEquipment", text("cbc:ID", transport.plate))),
    ),
    ...request.lines.map((line, index) =>
      el(
        "cac:DespatchLine",
        text("cbc:ID", String(index + 1)),
        text("cbc:DeliveredQuantity", trimmed(line.quantity), { unitCode: line.unit }),
        el("cac:OrderLineReference", text("cbc:LineID", String(index + 1))),
        el(
          "cac:Item",
          text("cbc:Description", line.description),
          line.code && el("cac:SellersItemIdentification", text("cbc:ID", line.code)),
          line.sunatCode && el("cac:CommodityClassification", text("cbc:ItemClassificationCode", line.sunatCode)),
        ),
      ),
    ),
  );
  return { fileName: `${issuer.ruc}-${GUIDE_CODE}-${series}-${number}`, root: "DespatchAdvice", xml };
}

/** Catalog 18: 01 with a carrier, 02 on our own. Each one has its own date. */
function stage(transport: GuideRequest["transport"]): string {
  const inside = (mode: string, ...children: Child[]) =>
    el("cac:ShipmentStage", text("cbc:TransportModeCode", mode), ...children);
  if (transport.kind === "public") {
    const { ruc, name, mtcNumber } = transport.carrier;
    return inside(
      "01",
      el(
        "cac:CarrierParty",
        partyId({ idType: "ruc", idNumber: ruc }),
        el("cac:PartyLegalEntity", text("cbc:RegistrationName", name), mtcNumber && text("cbc:CompanyID", mtcNumber)),
      ),
      el("cac:LoadingTransportEvent", text("cbc:OccurrenceDate", transport.handoverDate)),
    );
  }
  const period = el("cac:TransitPeriod", text("cbc:StartDate", transport.startDate));
  if (transport.kind === "private_light") return inside("02", period);
  const { driver } = transport;
  return inside(
    "02",
    period,
    el(
      "cac:DriverPerson",
      text("cbc:ID", driver.idNumber, { schemeID: ID_CODES[driver.idType] }),
      text("cbc:FirstName", driver.firstNames),
      text("cbc:FamilyName", driver.lastNames),
      text("cbc:JobTitle", "Principal"),
      el("cac:IdentityDocumentReference", text("cbc:ID", driver.licence)),
    ),
  );
}
