import type { BranchesResponse } from "@ticketya/erp-api/schemas/branches";
import type { CompanyResponse } from "@ticketya/erp-api/schemas/company";
import type {
  IssueDespatchGuideRequest,
  ToSendResponse,
  TransferGuideRequest,
} from "@ticketya/erp-api/schemas/despatch-guides";
import type { Party, PartyResponse } from "@ticketya/erp-api/schemas/parties";
import { isServiceUnit, SUNAT_UNITS } from "@ticketya/erp-api/schemas/product-catalogs";
import type { SalesDocument } from "@ticketya/erp-api/schemas/sales-documents";
import type { ProductStock } from "@ticketya/erp-api/schemas/stock";
import type { CarrierResponse, DriverResponse, VehicleResponse } from "@ticketya/erp-api/schemas/transport";
import type { Role } from "@ticketya/erp-api/session";
import { parseAmount } from "./amounts";
import { formatDate, isIsoDate } from "./dates";
import { formatQuantity, isNegative, subtract } from "./stock";
import { canMoveStock, checkQuantity } from "./transfers";

export type TransportKind = TransferGuideRequest["transport"]["kind"];
export type UnitCode = keyof typeof SUNAT_UNITS;

export const TRANSPORT_KINDS: Record<TransportKind, string> = {
  private: "Tu empresa",
  private_light: "Tu auto o moto",
  public: "Un transportista",
};

/** Which sale it is decides who takes the goods out of the stock: they must leave it once. */
export const REASONS = { register: "Venta de la caja", other: "Otro motivo" } as const;
export const YES_NO = { yes: "Sí, ahora", no: "No, ya salieron" } as const;

/** A guide has goods, never services. */
export const GOODS_UNITS = Object.entries(SUNAT_UNITS).filter(([code]) => !isServiceUnit(code)) as [UnitCode, string][];

export const MAX_LINES = 500;

/** How the goods travel, as it is typed: the same for every reason. */
export interface CarriageDraft {
  transportDate: string;
  weight: string;
  packages: string;
  note: string;
  kind: TransportKind;
  /** Ids of the saved ones. */
  driver: string;
  vehicle: string;
  carrier: string;
}

export const emptyCarriage = (today: string): CarriageDraft => ({
  transportDate: today,
  weight: "",
  packages: "",
  note: "",
  kind: "private",
  driver: "",
  vehicle: "",
  carrier: "",
});

export interface SavedTransport {
  drivers: readonly DriverResponse["driver"][];
  vehicles: readonly VehicleResponse["vehicle"][];
  carriers: readonly CarrierResponse["carrier"][];
}

export type SoldLine = ToSendResponse["lines"][number];

export interface GuideLine {
  key: string;
  /** Null: free text, which moves no stock. */
  found: ProductStock | null;
  /** What a factura or a boleta sold of it, with what is left to send. */
  sold?: SoldLine;
  description: string;
  unit: UnitCode;
  /** As typed. */
  quantity: string;
}

export interface Place {
  address: string;
  ubigeo: string | null;
}

export interface GuideDraft {
  reason: keyof typeof REASONS;
  /** The factura or boleta that it is for, instead of a reason. */
  salesDocumentId?: string;
  reasonText: string;
  /** For another reason, whether the goods leave the stock with it. Guessing would count them twice or never. */
  leaves: keyof typeof YES_NO | "";
  recipient: Party | null;
  /** Null: nobody touched it, so it is the only address that the recipient has, if there is one. */
  destination: Place | null;
  lines: GuideLine[];
  carriage: CarriageDraft;
}

export const emptyGuide = (today: string): GuideDraft => ({
  reason: "register",
  reasonText: "",
  leaves: "",
  recipient: null,
  destination: null,
  lines: [],
  carriage: emptyCarriage(today),
});

/** Empty when it is not known for sure how much is left: they must say it. */
export const soldLine = (sold: SoldLine): GuideLine => ({
  key: sold.productId,
  found: null,
  sold,
  description: "",
  unit: "NIU",
  quantity: Number(sold.certain) > 0 ? (parseAmount(sold.certain, "quantity") ?? "") : "",
});

/** The one of what a factura or a boleta has left to send. */
export const guideOf = (
  { id }: Pick<SalesDocument, "id">,
  lines: readonly SoldLine[],
  recipient: Party | null,
  today: string,
): GuideDraft => ({
  ...emptyGuide(today),
  salesDocumentId: id,
  recipient,
  lines: lines.map(soldLine),
});

/** With what is left now, which may be less than when they were added. */
export const withLeft = (lines: readonly GuideLine[], left: readonly SoldLine[]): GuideLine[] =>
  lines.map((line) => {
    if (!line.sold) return line;
    const { productId } = line.sold;
    return {
      ...line,
      sold: left.find((other) => other.productId === productId) ?? { ...line.sold, quantity: "0", certain: "0" },
    };
  });

/** By the name of its field. */
export type Errors = Record<string, string>;

/** What is wrong with a weight in kilos, or null. The API takes 12 digits and 3 decimals. */
function checkWeight(text: string): string | null {
  const value = parseAmount(text, "quantity");
  if (value === null || !/^\d{1,12}(\.\d{1,3})?$/.test(value))
    return "Escribe el peso en kilos, con 3 decimales como máximo.";
  return Number(value) > 0 ? null : "Debe ser más de cero.";
}

/** With all of it right, what the API needs. */
export function checkCarriage(
  draft: CarriageDraft,
  { drivers, vehicles, carriers }: SavedTransport,
  today: string,
): { errors: Errors; request: TransferGuideRequest | null } {
  const errors: Errors = {};
  const { transportDate, weight, packages, note, kind } = draft;
  if (!isIsoDate(transportDate)) errors.transportDate = "Escribe la fecha: dd/mm/aaaa.";
  else if (transportDate < today) errors.transportDate = `No puede ser antes de hoy, ${formatDate(today)}.`;
  const wrongWeight = checkWeight(weight);
  if (wrongWeight) errors.weight = wrongWeight;
  if (!/^\d{1,6}$/.test(packages.trim()) || Number(packages) < 1) errors.packages = "Escribe cuántos son: 1 o más.";

  let transport: TransferGuideRequest["transport"] | null = null;
  if (kind === "private_light") transport = { kind };
  if (kind === "private") {
    const driver = drivers.find(({ id }) => id === draft.driver);
    const vehicle = vehicles.find(({ id }) => id === draft.vehicle);
    if (!driver) errors.driver = "Elige al chofer.";
    if (!vehicle) errors.vehicle = "Elige el vehículo.";
    if (driver && vehicle) {
      const { id: _, ...copy } = driver;
      transport = { kind, plate: vehicle.plate, driver: copy };
    }
  }
  if (kind === "public") {
    const carrier = carriers.find(({ id }) => id === draft.carrier);
    if (!carrier) errors.carrier = "Elige al transportista.";
    else {
      const { id: _, ...copy } = carrier;
      transport = { kind, carrier: copy };
    }
  }
  const value = parseAmount(weight, "quantity");
  if (Object.keys(errors).length > 0 || !transport || value === null) return { errors, request: null };
  return {
    errors,
    request: {
      transportDate,
      transport,
      grossWeight: { value, unit: "KGM" },
      packages: Number(packages),
      ...(note.trim() && { note: note.trim() }),
    },
  };
}

type Company = NonNullable<CompanyResponse["company"]>;
type Branch = BranchesResponse["branches"][number];

/** Where the goods of a branch leave from, as in the API: establishment 0000 is the address of the company. */
export function originOf(company: Pick<Company, "address" | "ubigeo">, branch: Branch) {
  const ofCompany = branch.establishmentCode === "0000" && Boolean(company.address);
  const { address, ubigeo } = ofCompany ? company : branch;
  return { address, ubigeo, ofCompany };
}

/** The addresses that are known of someone: the one of its RUC, and where it receives goods. */
export function placesOf(party: PartyResponse["party"] | undefined): (Place & { id: string; label: string })[] {
  if (!party) return [];
  const own = party.address
    ? [{ id: party.id, label: "Su dirección", address: party.address, ubigeo: party.ubigeo }]
    : [];
  return [
    ...own,
    ...party.addresses.map(({ id, label, address, ubigeo }) => ({ id, label: label ?? address, address, ubigeo })),
  ];
}

const NOWHERE: Place = { address: "", ubigeo: null };
/** What was typed or chosen or, if nobody did, the only address there is. */
export const destinationOf = ({ destination }: Pick<GuideDraft, "destination">, places: readonly Place[]): Place =>
  destination ??
  (places.length === 1 && places[0] ? { address: places[0].address, ubigeo: places[0].ubigeo } : NOWHERE);

/** What is wrong with the quantity of a line, or with its product, which was found but cannot travel. */
function wrongLine({ found, sold, quantity }: GuideLine): string | null {
  if (found && (found.product.deletedAt || !found.product.active)) return "Está desactivado: quítalo de la guía.";
  // A guide takes fewer digits than a transfer.
  if (/^\d{8}/.test(parseAmount(quantity, "quantity") ?? "")) return "Escribe una cantidad menor.";
  const wrong = checkQuantity(quantity);
  if (wrong || !sold) return wrong;
  return isNegative(subtract(sold.quantity, parseAmount(quantity, "quantity") ?? "0"))
    ? `Quedan ${formatQuantity(sold.quantity)} por enviar.`
    : null;
}

export interface CheckedGuide {
  errors: Errors;
  request: Omit<IssueDespatchGuideRequest, "branchId"> | null;
}

export function checkGuide(
  draft: GuideDraft,
  {
    places,
    transport,
    today,
    roles,
  }: { places: readonly Place[]; transport: SavedTransport; today: string; roles: readonly Role[] },
): CheckedGuide {
  const { errors, request: carriage } = checkCarriage(draft.carriage, transport, today);
  const { reason, recipient, lines } = draft;
  const reasonText = draft.reasonText.trim();
  const destination = destinationOf(draft, places);
  const address = destination.address.trim();
  const { ubigeo } = destination;
  if (reason === "other" && reasonText.length < 3) errors.reasonText = "Escribe el motivo, con 3 letras o más.";
  if (reason === "other" && !draft.leaves) errors.leaves = "Elige una de las dos.";
  else if (reason === "other" && draft.leaves === "yes" && !canMoveStock(roles)) {
    errors.leaves = "Solo el almacén puede sacar productos sin una venta.";
  }
  if (!recipient) errors.recipient = "Elige a quién le llega.";
  else if (reason === "register" && !draft.salesDocumentId && !recipient.isCustomer) {
    errors.recipient = "No es uno de tus clientes: para una venta, elige a un cliente.";
  }
  if (!address) errors.address = "Escribe la dirección.";
  if (!ubigeo) errors.ubigeo = "Elige el distrito.";
  if (lines.length === 0) errors.lines = "Agrega al menos un producto.";
  // Codes that were read at once can go over it.
  if (lines.length > MAX_LINES) errors.lines = `Son ${lines.length} líneas: una guía tiene como máximo ${MAX_LINES}.`;
  for (const line of lines) {
    const quantity = wrongLine(line);
    if (quantity) errors[`${line.key}.quantity`] = quantity;
    if (!line.found && !line.sold && !line.description.trim()) errors[`${line.key}.description`] = "Escribe qué es.";
  }
  if (Object.keys(errors).length > 0 || !carriage || !recipient || !ubigeo) return { errors, request: null };
  return {
    errors,
    request: {
      ...carriage,
      recipientId: recipient.id,
      ...(draft.salesDocumentId && { salesDocumentId: draft.salesDocumentId }),
      reason:
        reason === "register"
          ? { kind: "sale", movesStock: false }
          : { kind: "other", description: reasonText, movesStock: draft.leaves === "yes" },
      destination: { address, ubigeo },
      // What was sold keeps the name that the document gives it.
      lines: lines.map(({ found, sold, description, unit, quantity }) => ({
        ...(sold && { productId: sold.productId, description: sold.description }),
        ...(found && { productId: found.product.id }),
        ...(!sold && !found && { description: description.trim(), unit }),
        quantity: parseAmount(quantity, "quantity") ?? quantity,
      })),
    },
  };
}

/** Of the way it travels, for whoever reviews it. */
export function describeTransport(transport: TransferGuideRequest["transport"]): string {
  if (transport.kind === "public") return transport.carrier.name;
  if (transport.kind === "private_light") return TRANSPORT_KINDS.private_light;
  return `${transport.driver.firstNames} ${transport.driver.lastNames}, placa ${transport.plate}`;
}
