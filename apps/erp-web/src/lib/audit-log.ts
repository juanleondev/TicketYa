import { AUDIT_HIDDEN_FIELDS } from "@ticketya/erp-api/schemas/audit-log";

/** Spanish names of what the audit log records. Whatever is missing here is shown as it comes. */
export const ENTITIES: Record<string, string> = {
  company: "Empresa",
  company_logo: "Logo",
  branch: "Sucursal",
  warehouse: "Almacén",
  document_series: "Serie",
  igv_rate: "Tasa de IGV",
};

const VERBS: Record<string, string> = {
  created: "Registró",
  updated: "Cambió",
  deleted: "Eliminó",
  restored: "Restauró",
};

const FIELDS: Record<string, string> = {
  ruc: "RUC",
  legalName: "Razón social",
  address: "Dirección",
  ubigeo: "Ubigeo",
  name: "Nombre",
  establishmentCode: "Código de establecimiento",
  phone: "Teléfono",
  storeId: "Tienda de TicketYa",
  active: "Activo",
  branchId: "Sucursal",
  isDefault: "Principal",
  type: "Tipo",
  series: "Serie",
  nextNumber: "Próximo número",
  lastNumber: "Último número",
  percentage: "Tasa (%)",
  validFrom: "Rige desde",
  contentType: "Formato",
  bytes: "Tamaño (bytes)",
};

const HIDDEN = new Set(AUDIT_HIDDEN_FIELDS);

/** `company.updated`: "Cambió · Empresa". */
export function describeAction(action: string, entity: string): string {
  const verb = action.slice(action.lastIndexOf(".") + 1);
  return `${VERBS[verb] ?? verb} · ${ENTITIES[entity] ?? entity}`;
}

export interface Change {
  field: string;
  before: string;
  after: string;
}

const isRow = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function text(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

/** The fields that changed, in the order of the row. */
export function describeChanges(before: unknown, after: unknown): Change[] {
  const [old, current] = [isRow(before) ? before : {}, isRow(after) ? after : {}];
  return [...new Set([...Object.keys(old), ...Object.keys(current)])]
    .filter((field) => !HIDDEN.has(field))
    .map((field) => ({ field: FIELDS[field] ?? field, before: text(old[field]), after: text(current[field]) }))
    .filter((change) => change.before !== change.after);
}
