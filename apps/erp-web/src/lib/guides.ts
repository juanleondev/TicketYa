import type { DespatchGuide, DespatchGuideSummary } from "@ticketya/erp-api/schemas/despatch-guides";
import { formatQuantity } from "./amounts";
import { type DocumentStatus, documentNumber, isInvalid } from "./document-status";

export const describeGuideReason = ({ reason, transfer }: Pick<DespatchGuideSummary, "reason" | "transfer">) => {
  if (reason.kind === "sale") return "Venta";
  if (reason.kind === "branch_transfer")
    return transfer ? `Traslado N.º ${transfer.number}` : "Traslado entre sucursales";
  return reason.description ?? "Otro motivo";
};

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

/** The name of its files for SUNAT, without extension: 09 is its code of a sender's guide. */
export const guideFileName = (guide: Pick<DespatchGuide, "issuer" | "series" | "number">) =>
  `${guide.issuer.ruc}-09-${documentNumber(guide)}`;
