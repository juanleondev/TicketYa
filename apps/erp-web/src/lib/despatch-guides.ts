import type { DriverResponse } from "@ticketya/erp-api/schemas/transport";
import type { Role } from "@ticketya/erp-api/session";
import { DOC_TYPES } from "./parties";

export const GUIDES_PATH = "/despatch-guides";
export const NEW_GUIDE_PATH = `${GUIDES_PATH}/new`;
export const TRANSPORT_PATH = `${GUIDES_PATH}/transport`;

/** As in the API: only they see the documents of the drivers. */
export const canIssueGuides = (roles: readonly Role[]) => roles.some((role) => role !== "accountant");

/** In `pattern` of a field: so many letters or digits. As the API, whatever spaces and dashes come between. */
export const codePattern = (length: string, characters = "A-Za-z0-9") =>
  String.raw`\s*([${characters}][\s\-]*){${length}}`;

/** For what cannot be only zeros. */
export const NOT_ZEROS = String.raw`(?![0\s\-]+$)`;

type Driver = Omit<DriverResponse["driver"], "id">;
export const driverName = ({ firstNames, lastNames }: Pick<Driver, "firstNames" | "lastNames">) =>
  `${firstNames} ${lastNames}`;
export const describeDriver = ({ idType, idNumber, licence }: Driver) =>
  `${DOC_TYPES[idType]} ${idNumber} · Licencia ${licence}`;

/** The API changes the type and the number of the document together. */
export const withDocument = <T extends { idType: string; idNumber: string }>(changes: Partial<T>, values: T) =>
  changes.idType === undefined && changes.idNumber === undefined
    ? changes
    : { ...changes, idType: values.idType, idNumber: values.idNumber };
