import type { DespatchGuide, DespatchGuideSummary } from "@ticketya/erp-api/schemas/despatch-guides";
import { findDistrict, formatDistrict } from "@ticketya/shared/ubigeo";
import { formatQuantity } from "./amounts";
import { type DocumentStatus, isInvalid } from "./document-status";

export const describeGuideReason = ({ reason, transfer }: Pick<DespatchGuideSummary, "reason" | "transfer">) => {
  if (reason.kind === "sale") return "Venta";
  if (reason.kind === "branch_transfer")
    return transfer ? `Traslado N.º ${transfer.number}` : "Traslado entre sucursales";
  return reason.description ?? "Otro motivo";
};

/** The address with its district, or its code when SUNAT has a newer one. */
export function describePlace({ address, ubigeo }: { address: string; ubigeo: string }): string {
  const district = findDistrict(ubigeo);
  return `${address}, ${district ? formatDistrict(district) : ubigeo}`;
}

export const formatWeight = ({ value, unit }: DespatchGuide["grossWeight"]) =>
  `${formatQuantity(value)} ${unit === "KGM" ? "kg" : Number(value) === 1 ? "tonelada" : "toneladas"}`;

export const DRIVER_IDS = { dni: "DNI", ce: "CE", passport: "Pasaporte" } as const;

export const describeTransport = ({ transport }: Pick<DespatchGuide, "transport">) =>
  ({
    private: "Vehículo de la empresa",
    private_light: "Auto o moto",
    public: "Transportista",
  })[transport.kind];

/** Whether the goods may be on the road with it. Null when there is nothing to warn. */
export function describeLeaving(status: DocumentStatus): string | null {
  if (status === "accepted") return null;
  if (isInvalid(status)) return "Esta guía no tiene validez para SUNAT. Los productos no pueden viajar con ella.";
  return "Los productos no pueden salir hasta que SUNAT acepte la guía.";
}
